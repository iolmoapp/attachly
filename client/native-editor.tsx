import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  Appearance,
  Platform,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type TextInputContentSizeChangeEventData,
  type TextInputScrollEventData,
  type TextLayoutEventData,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import {
  computeAndroidExtendedPaddingTop,
  computeNativePillBackspaceEdit,
  computeNativePillBoxFrames,
  computeNativePillRowMetrics,
  computeNativeVerticalScale,
  createInitialAndroidFontScaleCalibration,
  detectThemeModeFromForeground,
  findPillRanges,
  formatNativePillSpaces,
  mapPillsToMeasuredLines,
  stepAndroidFontScaleCalibration,
  stripNativePillSpaces,
  stripQuotesFromKnownPills,
  type AndroidFontScaleCalibrationState,
  type LinePillRow,
  type MeasuredSegmentRect,
  type MeasuredTextLine,
  type MentionRange,
  type PillDescriptor,
  type TextSegment,
} from "../shared/mentions";
import type { EditingTextInputHandleLike } from "./rich-editor";

export interface NativeComposerTextSource {
  subscribe(listener: () => void): () => void;
  getSnapshot(): string;
}

export type OrigJsxFn = (type: unknown, props: Record<string, unknown>, key?: unknown) => unknown;

export interface NativeComposerInputProps {
  OrigType: unknown;
  origJsx: OrigJsxFn;
  initialValue?: string;
  multiline?: boolean;
  allowFontScaling?: boolean;
  maxFontSizeMultiplier?: number | null;
  placeholderTextColor?: string;
  androidIntrinsicHeight?: { minHeight?: number; maxHeight?: number } | null;
  style?: StyleProp<TextStyle>;
  onChangeText?: (nextText: string) => void;
  onSelectionChange?: (event: {
    nativeEvent: {
      selection: { start: number; end: number };
      text?: string;
    };
  }) => void;
  onScroll?: (event: NativeSyntheticEvent<TextInputScrollEventData>) => void;
  onContentSizeChange?: (event: NativeSyntheticEvent<TextInputContentSizeChangeEventData>) => void;
  onLayout?: (event: LayoutChangeEvent) => void;
  pillLookup: ReadonlyMap<string, PillDescriptor>;
  activeMention: MentionRange | null;
  lastInsertedPillEndRef: { current: number | null };
  textSource?: NativeComposerTextSource | null;
}

export interface NativeMessageTextProps {
  OrigType: unknown;
  origJsx: OrigJsxFn;
  segments: readonly TextSegment[];
  passthroughProps: Record<string, unknown>;
}

// Non-zero 1/255 alpha avoids Android Fabric treating `transparent` (0) as unset inherited color.
const INVISIBLE_NATIVE_TEXT_COLOR = "rgba(0, 0, 0, 0.005)";
const NOOP_SUBSCRIBE = () => () => {};
const EMPTY_SNAPSHOT = () => "";
const CLIP_BLEED_X = 8;
const CLIP_BLEED_Y = 6;
// Net vertical clearance inside Paseo's native `MessagePreview` (`overflow: "scroll"`) so top-line
// and last-line pill borders never get sliced flat at the preview clip edge.
const MESSAGE_TOP_CLEARANCE = 4;
const MESSAGE_BOTTOM_CLEARANCE = 4;
// 1dp border + 4dp horizontal inner padding on each side; stays strictly inside CLIP_BLEED_X.
const PILL_OVERHANG_X = 5;
const COMPOSER_PILL_OVERHANG_RIGHT = 6;
const IS_ANDROID = Platform.OS === "android";
// Session-scoped Android font-scale calibration shared across composers for the same typography config.
const ANDROID_FONT_SCALE_CACHE = new Map<string, number>();

const MESSAGE_SPACER_RESET_STYLE: TextStyle = {
  color: INVISIBLE_NATIVE_TEXT_COLOR,
  backgroundColor: "transparent",
  borderWidth: 0,
  marginTop: 0,
  marginBottom: 0,
  marginLeft: 0,
  marginRight: 0,
  marginHorizontal: 0,
  marginVertical: 0,
  paddingTop: 0,
  paddingBottom: 0,
  paddingLeft: 0,
  paddingRight: 0,
  paddingHorizontal: 0,
  paddingVertical: 0,
  flex: 0,
  flexGrow: 0,
  flexShrink: 0,
};

const NATIVE_PILL_PALETTE = {
  dark: {
    fill: "rgba(148, 163, 184, 0.16)",
    border: "rgba(148, 163, 184, 0.42)",
    text: "#cbd5e1",
  },
  light: {
    fill: "rgba(100, 116, 139, 0.12)",
    border: "rgba(100, 116, 139, 0.36)",
    text: "#475569",
  },
} as const;

// Explicit literal absolute layout inside the expanded wrapper bounds (zero negative coords
// so Android's ViewGroup clipChildren never slices left/right/top rounded borders on edge pills).
const PILL_CLIP_STYLE: ViewStyle = {
  position: "absolute",
  top: 0,
  bottom: 0,
  left: 0,
  right: 0,
  overflow: "hidden",
};

const MEASURE_TEXT_BASE_STYLE: TextStyle = {
  position: "absolute",
  top: CLIP_BLEED_Y,
  left: CLIP_BLEED_X,
  right: CLIP_BLEED_X,
  opacity: 0,
};

const COMPACT_WRAPPER_STYLE: ViewStyle = {
  position: "relative",
  alignSelf: "stretch",
  flexShrink: 1,
  marginHorizontal: -CLIP_BLEED_X,
  paddingHorizontal: CLIP_BLEED_X,
  marginVertical: -CLIP_BLEED_Y,
  paddingVertical: CLIP_BLEED_Y,
};

const FULLSCREEN_WRAPPER_STYLE: ViewStyle = {
  position: "relative",
  alignSelf: "stretch",
  flex: 1,
  minHeight: 0,
  marginHorizontal: -CLIP_BLEED_X,
  paddingHorizontal: CLIP_BLEED_X,
  marginVertical: -CLIP_BLEED_Y,
  paddingVertical: CLIP_BLEED_Y,
};

const MESSAGE_WRAPPER_STYLE: ViewStyle = {
  position: "relative",
  marginHorizontal: -CLIP_BLEED_X,
  paddingHorizontal: CLIP_BLEED_X,
  marginTop: -(CLIP_BLEED_Y - MESSAGE_TOP_CLEARANCE),
  paddingTop: CLIP_BLEED_Y,
  marginBottom: -(CLIP_BLEED_Y - MESSAGE_BOTTOM_CLEARANCE),
  paddingBottom: CLIP_BLEED_Y,
};

export function resolveNativeThemeMode(
  style: StyleProp<TextStyle>,
  fallbackColor?: unknown,
): "dark" | "light" {
  const flat = StyleSheet.flatten(style);
  const fromStyle = detectThemeModeFromForeground(flat?.color);
  if (fromStyle) return fromStyle;
  const fromFallback = detectThemeModeFromForeground(fallbackColor);
  if (fromFallback) return fromFallback;
  return Appearance.getColorScheme() === "light" ? "light" : "dark";
}

interface NativeMeasuredPillRowProps {
  row: LinePillRow;
  leftOffset: number;
  top: number;
  height: number;
  spacerTextStyle: StyleProp<TextStyle>;
  palette: { fill: string; border: string };
  allowFontScaling?: boolean;
  maxFontSizeMultiplier?: number | null;
  overhangRight?: number;
  clampLeftZero?: boolean;
  maxRight?: number;
}

/**
 * Measures a single line's text segments via an invisible flat ruler and calibrates each pill's
 * `{ left, width }` against `onTextLayout`'s real `lineWidth` so horizontal borders stay snug and
 * symmetric regardless of Android BoringLayout, fontScale, custom fonts, or Unistyles scaling.
 */
function NativeMeasuredPillRow({
  row,
  leftOffset,
  top,
  height,
  spacerTextStyle,
  palette,
  allowFontScaling,
  maxFontSizeMultiplier,
  overhangRight,
  clampLeftZero,
  maxRight,
}: NativeMeasuredPillRowProps) {
  const rulerSegments = useMemo(
    () =>
      row.trailingText.length > 0
        ? [
            ...row.segments,
            { kind: "text" as const, text: row.trailingText, key: `l${row.lineIndex}-trail` },
          ]
        : row.segments,
    [row.lineIndex, row.segments, row.trailingText],
  );
  const spacerFontSig =
    spacerTextStyle &&
    typeof spacerTextStyle === "object" &&
    !Array.isArray(spacerTextStyle) &&
    typeof (spacerTextStyle as TextStyle).fontSize === "number"
      ? String((spacerTextStyle as TextStyle).fontSize)
      : "";
  const segSignature = useMemo(
    () => `${spacerFontSig}\u001E${rulerSegments.map((s) => `${s.kind}:${s.text}`).join("\u001F")}`,
    [rulerSegments, spacerFontSig],
  );
  const pillOnlySignature = useMemo(
    () => row.segments.map((s) => `${s.kind}:${s.text}`).join("\u001F"),
    [row.segments],
  );

  // Preserve unchanged prefix rects when only trailing text changes while typing: Android Fabric
  // does not re-fire `onLayout` on segments whose own `(x, width)` stayed identical.
  const pendingRef = useRef<{
    signature: string;
    fontSig: string;
    segments: readonly { key: string; text: string }[];
    rects: Array<MeasuredSegmentRect | undefined>;
  }>({ signature: segSignature, fontSig: spacerFontSig, segments: rulerSegments, rects: [] });

  if (pendingRef.current.signature !== segSignature) {
    const sameFont = pendingRef.current.fontSig === spacerFontSig;
    const prevSegments = pendingRef.current.segments;
    const prevRects = pendingRef.current.rects;
    const carried: Array<MeasuredSegmentRect | undefined> = new Array(rulerSegments.length);
    if (sameFont) {
      for (let i = 0; i < rulerSegments.length; i += 1) {
        const prevSeg = prevSegments[i];
        const nextSeg = rulerSegments[i]!;
        if (prevSeg && prevSeg.key === nextSeg.key && prevSeg.text === nextSeg.text && prevRects[i]) {
          carried[i] = prevRects[i];
        } else {
          break;
        }
      }
    }
    pendingRef.current = {
      signature: segSignature,
      fontSig: spacerFontSig,
      segments: rulerSegments,
      rects: carried,
    };
  }

  const [measured, setMeasured] = useState<{
    signature: string;
    rects: readonly MeasuredSegmentRect[];
    totalWidth: number;
  } | null>(null);

  const commitIfComplete = useCallback(
    (signature: string, rects: readonly (MeasuredSegmentRect | undefined)[], expectedLen: number) => {
      if (rects.length < expectedLen) return;
      let totalWidth = 0;
      const complete: MeasuredSegmentRect[] = [];
      for (let i = 0; i < expectedLen; i += 1) {
        const item = rects[i];
        if (!item) return;
        complete.push(item);
        const end = item.x + item.width;
        if (end > totalWidth) totalWidth = end;
      }
      setMeasured((prev) => {
        if (
          prev &&
          prev.signature === signature &&
          Math.abs(prev.totalWidth - totalWidth) < 0.25 &&
          prev.rects.length === complete.length &&
          prev.rects.every(
            (r, idx) =>
              Math.abs(r.x - complete[idx]!.x) < 0.25 &&
              Math.abs(r.width - complete[idx]!.width) < 0.25,
          )
        ) {
          return prev;
        }
        return { signature, rects: complete, totalWidth };
      });
    },
    [],
  );

  // If trailing text was deleted back to an already-measured prefix, commit immediately without
  // waiting for a non-existent `onLayout` event on the unchanged segments.
  useEffect(() => {
    const store = pendingRef.current;
    if (store.signature === segSignature) {
      commitIfComplete(segSignature, store.rects, rulerSegments.length);
    }
  }, [commitIfComplete, rulerSegments.length, segSignature]);

  const handleSegmentLayout = useCallback(
    (index: number, event: LayoutChangeEvent) => {
      const layout = event?.nativeEvent?.layout;
      if (!layout || !Number.isFinite(layout.x) || !Number.isFinite(layout.width)) return;
      const store = pendingRef.current;
      if (store.signature !== segSignature) return;
      store.rects[index] = { x: layout.x, width: layout.width };
      commitIfComplete(segSignature, store.rects, rulerSegments.length);
    },
    [commitIfComplete, rulerSegments.length, segSignature],
  );

  const lastStableFramesRef = useRef<{
    pillSig: string;
    frames: readonly { key: string; left: number; width: number }[];
  }>({ pillSig: "", frames: [] });

  const frames = useMemo(() => {
    if (measured && measured.signature === segSignature) {
      const computed = computeNativePillBoxFrames({
        segments: row.segments,
        segmentRects: measured.rects,
        totalSpacerWidth: measured.totalWidth,
        lineWidth: row.lineWidth,
        overhangX: PILL_OVERHANG_X,
        overhangRight,
        clampLeftZero,
        maxRight,
      });
      lastStableFramesRef.current = { pillSig: pillOnlySignature, frames: computed };
      return computed;
    }
    // Keep the previously measured pill boxes visible for the single frame while newly typed
    // trailing text finishes measuring so pills never flicker or vanish while typing.
    if (lastStableFramesRef.current.pillSig === pillOnlySignature) {
      return lastStableFramesRef.current.frames;
    }
    return [];
  }, [
    clampLeftZero,
    maxRight,
    measured,
    overhangRight,
    pillOnlySignature,
    row.lineWidth,
    row.segments,
    segSignature,
  ]);

  return (
    <>
      <View
        pointerEvents="none"
        accessible={false}
        style={{
          position: "absolute",
          left: 0,
          top,
          width: 4000,
          height,
          flexDirection: "row",
          alignItems: "center",
          opacity: 0,
        }}
      >
        {rulerSegments.map((seg, idx) => (
          <Text
            key={seg.key}
            accessible={false}
            allowFontScaling={allowFontScaling}
            maxFontSizeMultiplier={maxFontSizeMultiplier}
            style={spacerTextStyle}
            onLayout={(event) => handleSegmentLayout(idx, event)}
          >
            {seg.text}
          </Text>
        ))}
      </View>
      {frames.map((frame) => (
        <View
          key={frame.key}
          pointerEvents="none"
          accessible={false}
          style={{
            position: "absolute",
            left: leftOffset + frame.left,
            top,
            width: frame.width,
            height,
            backgroundColor: palette.fill,
            borderColor: palette.border,
            borderWidth: 1,
            borderRadius: 6,
          }}
        />
      ))}
    </>
  );
}

function extractTypographyStyle(flat: TextStyle): TextStyle {
  return {
    ...(flat.fontFamily !== undefined ? { fontFamily: flat.fontFamily } : {}),
    ...(flat.fontSize !== undefined ? { fontSize: flat.fontSize } : {}),
    ...(flat.fontWeight !== undefined ? { fontWeight: flat.fontWeight } : {}),
    ...(flat.fontStyle !== undefined ? { fontStyle: flat.fontStyle } : {}),
    ...(flat.fontVariant !== undefined ? { fontVariant: flat.fontVariant } : {}),
    ...(flat.letterSpacing !== undefined ? { letterSpacing: flat.letterSpacing } : {}),
    ...(flat.lineHeight !== undefined ? { lineHeight: flat.lineHeight } : {}),
    ...(flat.textAlign !== undefined ? { textAlign: flat.textAlign } : {}),
    ...(flat.writingDirection !== undefined ? { writingDirection: flat.writingDirection } : {}),
    ...(flat.includeFontPadding !== undefined
      ? { includeFontPadding: flat.includeFontPadding }
      : {}),
  };
}

function resolvePaddingNumber(
  specific: unknown,
  axis: unknown,
  all: unknown,
  fallback: number,
): number {
  if (typeof specific === "number") return specific;
  if (typeof axis === "number") return axis;
  if (typeof all === "number") return all;
  return fallback;
}

function normalizeMeasuredLines(
  rawLines: readonly {
    text?: string;
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    ascender?: number;
    descender?: number;
    capHeight?: number;
  }[],
): MeasuredTextLine[] {
  return rawLines.map((line) => ({
    text: (typeof line.text === "string" ? line.text : "").replace(/\u200B/g, ""),
    x: typeof line.x === "number" && Number.isFinite(line.x) ? line.x : 0,
    y: typeof line.y === "number" && Number.isFinite(line.y) ? line.y : 0,
    width: typeof line.width === "number" && Number.isFinite(line.width) ? line.width : 0,
    height: typeof line.height === "number" && Number.isFinite(line.height) ? line.height : 0,
    ...(typeof line.ascender === "number" && Number.isFinite(line.ascender)
      ? { ascender: line.ascender }
      : {}),
    ...(typeof line.descender === "number" && Number.isFinite(line.descender)
      ? { descender: line.descender }
      : {}),
    ...(typeof line.capHeight === "number" && Number.isFinite(line.capHeight)
      ? { capHeight: line.capHeight }
      : {}),
  }));
}

function areMeasuredLinesEqual(
  prev: readonly MeasuredTextLine[],
  next: readonly MeasuredTextLine[],
): boolean {
  if (prev.length !== next.length) return false;
  for (let i = 0; i < prev.length; i += 1) {
    const a = prev[i]!;
    const b = next[i]!;
    if (
      a.text !== b.text ||
      Math.abs(a.x - b.x) >= 0.5 ||
      Math.abs(a.y - b.y) >= 0.5 ||
      Math.abs(a.width - b.width) >= 0.5 ||
      Math.abs(a.height - b.height) >= 0.5 ||
      Math.abs((a.ascender ?? 0) - (b.ascender ?? 0)) >= 0.5 ||
      Math.abs((a.capHeight ?? 0) - (b.capHeight ?? 0)) >= 0.5
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Native iOS & Android composer wrapper that keeps Paseo's real PasteInput/TextInput on top
 * (preserving Gboard/iOS IME, paste, cursor, and selection) while drawing rounded bordered
 * neutral-grey pill `<View>`s aligned to `onTextLayout` lines and Android's `getExtendedPaddingTop`.
 */
export const AttachlyNativeComposerInput = forwardRef<
  EditingTextInputHandleLike,
  NativeComposerInputProps
>(function AttachlyNativeComposerInput(props, ref) {
  const {
    OrigType,
    origJsx,
    pillLookup,
    activeMention,
    lastInsertedPillEndRef,
    textSource,
    onChangeText,
    onSelectionChange,
    onScroll,
    onContentSizeChange,
    onLayout,
    androidIntrinsicHeight,
    style,
    ...rest
  } = props;

  const initialValue =
    typeof rest.initialValue === "string" ? stripNativePillSpaces(rest.initialValue) : "";
  const multiline = rest.multiline !== false;
  const allowFontScaling =
    typeof rest.allowFontScaling === "boolean" ? rest.allowFontScaling : undefined;
  const maxFontSizeMultiplier =
    typeof rest.maxFontSizeMultiplier === "number" || rest.maxFontSizeMultiplier === null
      ? rest.maxFontSizeMultiplier
      : undefined;

  const innerRef = useRef<EditingTextInputHandleLike | null>(null);
  const selectionRef = useRef<{ start: number; end: number }>({
    start: initialValue.length,
    end: initialValue.length,
  });
  const initialFormattedRef = useRef<string | null>(null);
  if (initialFormattedRef.current === null) {
    const initialPills =
      initialValue.length > 0 && pillLookup.size > 0
        ? findPillRanges(initialValue, pillLookup, { activeMention })
        : [];
    initialFormattedRef.current = formatNativePillSpaces(initialValue, initialPills);
  }
  const nativeTextRef = useRef<string>(initialFormattedRef.current);
  const skipEchoTextRef = useRef<string | null>(null);
  const [localText, setLocalText] = useState<string>(initialValue);
  const [scrollOffsetY, setScrollOffsetY] = useState<number>(0);
  const [inputHeight, setInputHeight] = useState<number>(0);
  const [inputBox, setInputBox] = useState<{ x: number; width: number }>({
    x: CLIP_BLEED_X,
    width: 0,
  });
  const [editContentHeight, setEditContentHeight] = useState<number>(0);
  const [probeLineHeight, setProbeLineHeight] = useState<number>(0);
  const lastStableScaleRef = useRef<number>(1);
  // Tracks pills already rendered on screen so tapping right after a pill still deletes it atomically.
  const renderedPillKeysRef = useRef<Set<string>>(new Set());
  const [measuredSnapshot, setMeasuredSnapshot] = useState<{
    text: string;
    fontSize: number;
    lines: readonly MeasuredTextLine[];
  }>({ text: "", fontSize: 0, lines: [] });
  const measuredLines = measuredSnapshot.lines;

  const baseTypographyInfo = useMemo(() => {
    const flat = StyleSheet.flatten(style) ?? {};
    const typography = extractTypographyStyle(flat);
    const baseFontSize =
      typeof typography.fontSize === "number" &&
      Number.isFinite(typography.fontSize) &&
      typography.fontSize > 0
        ? typography.fontSize
        : 14;
    const fontConfigKey = `${baseFontSize}:${String(typography.fontFamily ?? "")}:${String(allowFontScaling ?? "")}:${String(maxFontSizeMultiplier ?? "")}`;
    return { flat, typography, baseFontSize, fontConfigKey };
  }, [allowFontScaling, maxFontSizeMultiplier, style]);

  const [fontCalState, setFontCalState] = useState<AndroidFontScaleCalibrationState>(() => {
    if (!IS_ANDROID) {
      return { ...createInitialAndroidFontScaleCalibration(1), converged: true };
    }
    const cached = ANDROID_FONT_SCALE_CACHE.get(baseTypographyInfo.fontConfigKey);
    if (cached !== undefined) {
      return { ...createInitialAndroidFontScaleCalibration(cached), converged: true };
    }
    return createInitialAndroidFontScaleCalibration(1);
  });
  const fontConfigKeyRef = useRef<string>(baseTypographyInfo.fontConfigKey);
  useEffect(() => {
    if (!IS_ANDROID) return;
    if (fontConfigKeyRef.current === baseTypographyInfo.fontConfigKey) return;
    fontConfigKeyRef.current = baseTypographyInfo.fontConfigKey;
    const cached = ANDROID_FONT_SCALE_CACHE.get(baseTypographyInfo.fontConfigKey);
    setProbeLineHeight(0);
    setFontCalState(
      cached !== undefined
        ? { ...createInitialAndroidFontScaleCalibration(cached), converged: true }
        : createInitialAndroidFontScaleCalibration(1),
    );
  }, [baseTypographyInfo.fontConfigKey]);
  const [messageWidth, setMessageWidth] = useState<number>(0);

  const handleMessageWrapperLayout = useCallback((event: LayoutChangeEvent) => {
    const w = event?.nativeEvent?.layout?.width;
    if (typeof w === "number" && Number.isFinite(w) && w > CLIP_BLEED_X * 2) {
      const inner = w - CLIP_BLEED_X * 2;
      setMessageWidth((prev) => (Math.abs(prev - inner) >= 0.5 ? inner : prev));
    }
  }, []);

  const syncedExternalText = useSyncExternalStore(
    textSource ? textSource.subscribe : NOOP_SUBSCRIBE,
    textSource ? textSource.getSnapshot : EMPTY_SNAPSHOT,
    textSource ? textSource.getSnapshot : EMPTY_SNAPSHOT,
  );
  const liveText = stripNativePillSpaces(textSource ? syncedExternalText : localText);

  const liveTextRef = useRef<string>(liveText);
  liveTextRef.current = liveText;
  const pillLookupRef = useRef(pillLookup);
  pillLookupRef.current = pillLookup;
  const activeMentionRef = useRef(activeMention);
  activeMentionRef.current = activeMention;
  const onChangeTextRef = useRef(onChangeText);
  onChangeTextRef.current = onChangeText;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const onScrollRef = useRef(onScroll);
  onScrollRef.current = onScroll;
  const onContentSizeChangeRef = useRef(onContentSizeChange);
  onContentSizeChangeRef.current = onContentSizeChange;
  const onLayoutRef = useRef(onLayout);
  onLayoutRef.current = onLayout;

  useEffect(() => {
    if (!textSource && initialValue !== liveTextRef.current) {
      liveTextRef.current = initialValue;
      setLocalText(initialValue);
    }
  }, [initialValue, textSource]);

  useEffect(() => {
    if (liveText.length === 0) {
      renderedPillKeysRef.current.clear();
      if (scrollOffsetY !== 0) setScrollOffsetY(0);
      if (editContentHeight !== 0) setEditContentHeight(0);
    }
  }, [editContentHeight, liveText.length, scrollOffsetY]);

  // Strip surrounding quotes from known `@"..."` attachment tokens (e.g. drafts synced from Mac)
  // so mobile pills render cleanly as `@file name.png` without visible quotes.
  useEffect(() => {
    if (pillLookup.size === 0 || !liveText.includes('@"')) return;
    const normalized = stripQuotesFromKnownPills({
      text: liveText,
      lookup: pillLookup,
      activeMention,
      selection: selectionRef.current,
    });
    if (!normalized.changed) return;
    const nextPills = findPillRanges(normalized.text, pillLookup, { activeMention });
    const nextDisplay = formatNativePillSpaces(normalized.text, nextPills);
    liveTextRef.current = normalized.text;
    nativeTextRef.current = nextDisplay;
    skipEchoTextRef.current = nextDisplay;
    selectionRef.current = normalized.selection;
    if (!textSource) setLocalText(normalized.text);
    innerRef.current?.replaceText(nextDisplay, normalized.selection);
    onChangeTextRef.current?.(normalized.text);
  }, [activeMention, liveText, pillLookup, textSource]);

  const handleSelectionChange = useCallback(
    (event: {
      nativeEvent: {
        selection: { start: number; end: number };
        text?: string;
      };
    }) => {
      const sel = event?.nativeEvent?.selection;
      if (sel && typeof sel.start === "number" && typeof sel.end === "number") {
        selectionRef.current = { start: sel.start, end: sel.end };
      }
      if (typeof event?.nativeEvent?.text === "string") {
        const cleaned = stripNativePillSpaces(event.nativeEvent.text);
        if (cleaned !== event.nativeEvent.text) {
          onSelectionChangeRef.current?.({
            ...event,
            nativeEvent: { ...event.nativeEvent, text: cleaned },
          });
          return;
        }
      }
      onSelectionChangeRef.current?.(event);
    },
    [],
  );

  useImperativeHandle(
    ref,
    () => ({
      focus: () => innerRef.current?.focus(),
      blur: () => innerRef.current?.blur(),
      isFocused: () => innerRef.current?.isFocused() ?? false,
      getText: () => stripNativePillSpaces(innerRef.current?.getText() ?? liveTextRef.current),
      replaceText: (
        nextText: string,
        selection?: { start: number; end: number },
        options?: unknown,
      ) => {
        const canonical = stripNativePillSpaces(nextText);
        const nextPills =
          canonical.length > 0 && pillLookupRef.current.size > 0
            ? findPillRanges(canonical, pillLookupRef.current)
            : [];
        const formatted = formatNativePillSpaces(canonical, nextPills);
        liveTextRef.current = canonical;
        nativeTextRef.current = formatted;
        if (selection) selectionRef.current = selection;
        if (!textSource) setLocalText(canonical);
        if (canonical.length === 0) setScrollOffsetY(0);
        (
          innerRef.current?.replaceText as
            | ((text: string, sel?: { start: number; end: number }, opts?: unknown) => void)
            | undefined
        )?.(formatted, selection, options);
      },
      setSelection: (selection: { start: number; end: number }) => {
        selectionRef.current = selection;
        innerRef.current?.setSelection(selection);
      },
      reset: () => {
        liveTextRef.current = "";
        nativeTextRef.current = "";
        skipEchoTextRef.current = null;
        renderedPillKeysRef.current.clear();
        if (!textSource) setLocalText("");
        setScrollOffsetY(0);
        setEditContentHeight(0);
        lastInsertedPillEndRef.current = null;
        innerRef.current?.reset();
      },
      getNativeRef: () => innerRef.current?.getNativeRef() ?? null,
    }),
    [lastInsertedPillEndRef, textSource],
  );

  const handleChangeText = useCallback(
    (rawNextText: string) => {
      if (skipEchoTextRef.current !== null && rawNextText === skipEchoTextRef.current) {
        skipEchoTextRef.current = null;
        nativeTextRef.current = rawNextText;
        return;
      }
      skipEchoTextRef.current = null;
      nativeTextRef.current = rawNextText;

      const nextText = stripNativePillSpaces(rawNextText);
      const prevText = liveTextRef.current;

      if (pillLookupRef.current.size > 0 && nextText.length === prevText.length - 1) {
        const active = activeMentionRef.current;
        const allPrevPills = findPillRanges(prevText, pillLookupRef.current);
        const prevPills = allPrevPills.filter(
          (pill) =>
            !active ||
            !(pill.start < active.end && active.start < pill.end) ||
            renderedPillKeysRef.current.has(`${pill.start}:${pill.rawToken}`),
        );
        const deleted = computeNativePillBackspaceEdit({
          prevText,
          nextText,
          prevPills,
          justInsertedEnd: lastInsertedPillEndRef.current,
        });
        if (deleted) {
          const remainingPills =
            deleted.text.length > 0
              ? findPillRanges(deleted.text, pillLookupRef.current, {
                  activeMention: activeMentionRef.current,
                })
              : [];
          const nextDisplay = formatNativePillSpaces(deleted.text, remainingPills);
          liveTextRef.current = deleted.text;
          nativeTextRef.current = nextDisplay;
          skipEchoTextRef.current = nextDisplay;
          selectionRef.current = { start: deleted.cursor, end: deleted.cursor };
          lastInsertedPillEndRef.current = null;
          if (!textSource) setLocalText(deleted.text);
          if (deleted.text.length === 0) setScrollOffsetY(0);
          innerRef.current?.replaceText(nextDisplay, {
            start: deleted.cursor,
            end: deleted.cursor,
          });
          onChangeTextRef.current?.(deleted.text);
          onSelectionChangeRef.current?.({
            nativeEvent: {
              selection: { start: deleted.cursor, end: deleted.cursor },
              text: deleted.text,
            },
          });
          return;
        }
      }

      liveTextRef.current = nextText;
      lastInsertedPillEndRef.current = null;
      if (!textSource) setLocalText(nextText);
      if (nextText.length === 0) setScrollOffsetY(0);
      onChangeTextRef.current?.(nextText);
    },
    [lastInsertedPillEndRef, textSource],
  );

  const handleScroll = useCallback((event: NativeSyntheticEvent<TextInputScrollEventData>) => {
    const nextY = event?.nativeEvent?.contentOffset?.y;
    if (typeof nextY === "number" && Number.isFinite(nextY)) {
      const clamped = Math.max(0, nextY);
      setScrollOffsetY((prev) => (Math.abs(prev - clamped) >= 0.5 ? clamped : prev));
    }
    onScrollRef.current?.(event);
  }, []);

  const handleContentSizeChange = useCallback(
    (event: NativeSyntheticEvent<TextInputContentSizeChangeEventData>) => {
      const nextH = event?.nativeEvent?.contentSize?.height;
      if (typeof nextH === "number" && Number.isFinite(nextH) && nextH > 0) {
        setEditContentHeight((prev) => (Math.abs(prev - nextH) >= 0.25 ? nextH : prev));
      }
      onContentSizeChangeRef.current?.(event);
    },
    [],
  );

  const handleProbeTextLayout = useCallback((event: NativeSyntheticEvent<TextLayoutEventData>) => {
    const first = event?.nativeEvent?.lines?.[0];
    if (first && typeof first.height === "number" && Number.isFinite(first.height) && first.height > 0) {
      setProbeLineHeight((prev) => (Math.abs(prev - first.height) >= 0.1 ? first.height : prev));
    }
  }, []);

  const updateInputHeight = useCallback((height: unknown) => {
    if (typeof height === "number" && Number.isFinite(height) && height > 0) {
      setInputHeight((prev) => (Math.abs(prev - height) >= 0.5 ? height : prev));
    }
  }, []);

  const handleInputLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const layout = event?.nativeEvent?.layout;
      if (layout) {
        updateInputHeight(layout.height);
        if (
          typeof layout.width === "number" &&
          Number.isFinite(layout.width) &&
          layout.width > 0 &&
          typeof layout.x === "number" &&
          Number.isFinite(layout.x)
        ) {
          setInputBox((prev) =>
            Math.abs(prev.width - layout.width) >= 0.5 || Math.abs(prev.x - layout.x) >= 0.5
              ? { x: layout.x, width: layout.width }
              : prev,
          );
        }
      }
      onLayoutRef.current?.(event);
    },
    [updateInputHeight],
  );

  const handleWrapperLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const h = event?.nativeEvent?.layout?.height;
      if (typeof h === "number" && Number.isFinite(h) && h > CLIP_BLEED_Y * 2) {
        updateInputHeight(h - CLIP_BLEED_Y * 2);
      }
    },
    [updateInputHeight],
  );

  const effectiveMeasureFontSize = useMemo(() => {
    if (!IS_ANDROID || Math.abs(fontCalState.scale - 1) <= 0.002) {
      return baseTypographyInfo.typography.fontSize;
    }
    return Math.round(baseTypographyInfo.baseFontSize * fontCalState.scale * 100) / 100;
  }, [baseTypographyInfo.baseFontSize, baseTypographyInfo.typography.fontSize, fontCalState.scale]);

  const effectiveMeasureFontSizeNum =
    typeof effectiveMeasureFontSize === "number" && Number.isFinite(effectiveMeasureFontSize)
      ? effectiveMeasureFontSize
      : baseTypographyInfo.baseFontSize;

  const displayTextRef = useRef<string>("");
  const effectiveFontSizeRef = useRef<number>(effectiveMeasureFontSizeNum);
  effectiveFontSizeRef.current = effectiveMeasureFontSizeNum;

  const handleMeasureTextLayout = useCallback(
    (event: NativeSyntheticEvent<TextLayoutEventData>) => {
      const raw = event?.nativeEvent?.lines;
      if (!Array.isArray(raw)) return;
      // Strip the synthetic trailing `\n\u200B` sentinel line used on Android to force StaticLayout.
      const trimmed =
        IS_ANDROID && raw.length > 1 && raw[raw.length - 1]?.text === "\u200B"
          ? raw.slice(0, -1)
          : raw;
      const next = normalizeMeasuredLines(trimmed);
      const snapText = displayTextRef.current;
      const snapFont = effectiveFontSizeRef.current;
      setMeasuredSnapshot((prev) =>
        prev.text === snapText &&
        Math.abs(prev.fontSize - snapFont) < 0.01 &&
        areMeasuredLinesEqual(prev.lines, next)
          ? prev
          : { text: snapText, fontSize: snapFont, lines: next },
      );
    },
    [],
  );

  const {
    wrapperStyle,
    adjustedInputStyle,
    probeTextStyle,
    measureTextStyle,
    spacerTextStyle,
    palette,
    paddingTop,
    paddingBottom,
    paddingLeft,
  } = useMemo(() => {
    const { flat, typography } = baseTypographyInfo;
    const isFullscreen = flat.flex === 1 || flat.height === "100%";
    // Match iOS TextInput's default multiline `paddingTop: 5` and neutralize Android theme EditText padding.
    const defaultTop = Platform.OS === "ios" && multiline ? 5 : 0;
    const pTop = resolvePaddingNumber(flat.paddingTop, flat.paddingVertical, flat.padding, defaultTop);
    const pBottom = resolvePaddingNumber(flat.paddingBottom, flat.paddingVertical, flat.padding, 0);
    const pLeft = resolvePaddingNumber(
      flat.paddingLeft ?? flat.paddingStart,
      flat.paddingHorizontal,
      flat.padding,
      0,
    );
    const pRight = resolvePaddingNumber(
      flat.paddingRight ?? flat.paddingEnd,
      flat.paddingHorizontal,
      flat.padding,
      0,
    );

    const explicitPadding: TextStyle = {
      backgroundColor: "transparent",
      paddingTop: pTop,
      paddingBottom: pBottom,
      paddingLeft: pLeft,
      paddingRight: pRight,
      ...(Platform.OS === "android"
        ? { textAlignVertical: flat.textAlignVertical ?? "top" }
        : {}),
    };

    const calibratedTypography: TextStyle = {
      ...typography,
      ...(effectiveMeasureFontSize !== undefined ? { fontSize: effectiveMeasureFontSize } : {}),
    };

    const measure: TextStyle = {
      ...MEASURE_TEXT_BASE_STYLE,
      ...calibratedTypography,
      ...(inputBox.width > 0
        ? { left: inputBox.x, width: inputBox.width, right: undefined }
        : {}),
      paddingTop: 0,
      paddingBottom: 0,
      paddingLeft: pLeft,
      paddingRight: pRight,
      color: INVISIBLE_NATIVE_TEXT_COLOR,
    };

    const probe: TextStyle = {
      position: "absolute",
      top: 0,
      left: 0,
      opacity: 0,
      ...typography,
      paddingTop: 0,
      paddingBottom: 0,
      paddingLeft: 0,
      paddingRight: 0,
      color: INVISIBLE_NATIVE_TEXT_COLOR,
    };

    const spacer: TextStyle = {
      ...calibratedTypography,
      color: INVISIBLE_NATIVE_TEXT_COLOR,
    };

    const mode = resolveNativeThemeMode(style, rest.placeholderTextColor);
    return {
      wrapperStyle: isFullscreen ? FULLSCREEN_WRAPPER_STYLE : COMPACT_WRAPPER_STYLE,
      adjustedInputStyle: [style, explicitPadding],
      probeTextStyle: probe,
      measureTextStyle: measure,
      spacerTextStyle: spacer,
      palette: NATIVE_PILL_PALETTE[mode],
      paddingTop: pTop,
      paddingBottom: pBottom,
      paddingLeft: pLeft,
    };
  }, [
    baseTypographyInfo,
    effectiveMeasureFontSize,
    inputBox.width,
    inputBox.x,
    multiline,
    rest.placeholderTextColor,
    style,
  ]);

  const pillRanges = useMemo(
    () =>
      liveText.length > 0 && pillLookup.size > 0
        ? findPillRanges(liveText, pillLookup, { activeMention })
        : [],
    [activeMention, liveText, pillLookup],
  );
  for (const pill of pillRanges) {
    renderedPillKeysRef.current.add(`${pill.start}:${pill.rawToken}`);
  }
  const hasPills = pillRanges.length > 0;
  const displayText = useMemo(
    () => formatNativePillSpaces(liveText, pillRanges),
    [liveText, pillRanges],
  );
  displayTextRef.current = displayText;

  // Keep native EditText boundary spaces widened around pills (e.g. synced Mac drafts or newly typed spaces)
  // without ever firing during normal word typing away from pill edges.
  useEffect(() => {
    if (displayText === nativeTextRef.current) return;
    if (stripNativePillSpaces(nativeTextRef.current) !== liveText) return;
    nativeTextRef.current = displayText;
    skipEchoTextRef.current = displayText;
    innerRef.current?.replaceText(displayText, selectionRef.current);
  }, [displayText, liveText]);

  useEffect(() => {
    if (!hasPills && measuredLines.length > 0) {
      setMeasuredSnapshot({ text: "", fontSize: 0, lines: [] });
    }
  }, [hasPills, measuredLines.length]);

  const measuredContentHeight = useMemo(() => {
    if (measuredLines.length === 0) return 0;
    const lastLine = measuredLines[measuredLines.length - 1]!;
    return lastLine.y + lastLine.height;
  }, [measuredLines]);

  const editLayoutHeight =
    IS_ANDROID && editContentHeight > 0
      ? Math.max(0, editContentHeight - paddingTop - paddingBottom)
      : 0;

  // Fast 1-line Android calibration: lock onto exact EditText-vs-<Text> font scale on the very
  // first single-line character (even before any pill is inserted) and cache across composers.
  useEffect(() => {
    if (!IS_ANDROID || fontCalState.converged) return;
    if (liveText.length === 0 || liveText.includes("\n")) return;
    if (editLayoutHeight <= 0 || probeLineHeight <= 0) return;
    if (editLayoutHeight >= probeLineHeight * 1.42) return;
    const direct = Math.round((editLayoutHeight / probeLineHeight) * 10000) / 10000;
    if (direct < 0.78 || direct > 1.15) return;
    ANDROID_FONT_SCALE_CACHE.set(baseTypographyInfo.fontConfigKey, direct);
    setFontCalState({
      scale: direct,
      lo: direct,
      hi: direct,
      attempts: 1,
      converged: true,
      bestScale: direct,
      bestRelErr: 0,
    });
  }, [
    baseTypographyInfo.fontConfigKey,
    editLayoutHeight,
    fontCalState.converged,
    liveText,
    probeLineHeight,
  ]);

  // Multi-line cold-start Android calibration: converge measureText fontSize against EditText's
  // actual DynamicLayout height so wrapped line breaks & horizontal widths match 1:1.
  useEffect(() => {
    if (!IS_ANDROID || fontCalState.converged || !hasPills) return;
    if (editLayoutHeight <= 0 || measuredContentHeight <= 0 || measuredLines.length === 0) return;
    if (
      measuredSnapshot.text !== displayText ||
      Math.abs(measuredSnapshot.fontSize - effectiveMeasureFontSizeNum) >= 0.01
    ) {
      return;
    }
    const next = stepAndroidFontScaleCalibration({
      state: fontCalState,
      editLayoutHeight,
      measuredContentHeight,
      measuredLineCount: measuredLines.length,
    });
    if (next !== fontCalState) {
      if (next.converged) {
        ANDROID_FONT_SCALE_CACHE.set(baseTypographyInfo.fontConfigKey, next.scale);
      }
      setFontCalState(next);
    }
  }, [
    baseTypographyInfo.fontConfigKey,
    displayText,
    editLayoutHeight,
    effectiveMeasureFontSizeNum,
    fontCalState,
    hasPills,
    measuredContentHeight,
    measuredLines.length,
    measuredSnapshot.fontSize,
    measuredSnapshot.text,
  ]);

  // Self-heal if a cached/converged calibration shows sustained (>250ms idle) height divergence.
  useEffect(() => {
    if (!IS_ANDROID || !fontCalState.converged || !hasPills) return;
    if (editLayoutHeight <= 0 || measuredContentHeight <= 0 || measuredLines.length === 0) return;
    if (
      measuredSnapshot.text !== displayText ||
      Math.abs(measuredSnapshot.fontSize - effectiveMeasureFontSizeNum) >= 0.01
    ) {
      return;
    }
    const relErr = Math.abs(editLayoutHeight / measuredContentHeight - 1);
    if (relErr <= 0.03) return;
    const timer = setTimeout(() => {
      ANDROID_FONT_SCALE_CACHE.delete(baseTypographyInfo.fontConfigKey);
      setFontCalState(createInitialAndroidFontScaleCalibration(fontCalState.scale));
    }, 250);
    return () => clearTimeout(timer);
  }, [
    baseTypographyInfo.fontConfigKey,
    displayText,
    editLayoutHeight,
    effectiveMeasureFontSizeNum,
    fontCalState.converged,
    fontCalState.scale,
    hasPills,
    measuredContentHeight,
    measuredLines.length,
    measuredSnapshot.fontSize,
    measuredSnapshot.text,
  ]);

  const verticalScale = useMemo(() => {
    if (!IS_ANDROID) return 1;
    const next = computeNativeVerticalScale({
      editLayoutHeight,
      measuredContentHeight,
      prevScale: lastStableScaleRef.current,
    });
    lastStableScaleRef.current = next;
    return next;
  }, [editLayoutHeight, measuredContentHeight]);

  const extendedTopOffset = useMemo(() => {
    if (!IS_ANDROID || measuredLines.length === 0) return 0;
    const intrinsicMin =
      typeof androidIntrinsicHeight?.minHeight === "number" &&
      Number.isFinite(androidIntrinsicHeight.minHeight)
        ? androidIntrinsicHeight.minHeight
        : 0;
    if (intrinsicMin <= 0 || inputHeight <= 0) return 0;
    const firstLine = measuredLines[0]!;
    const effectiveContentHeight =
      editLayoutHeight > 0 ? editLayoutHeight : measuredContentHeight * verticalScale;
    return computeAndroidExtendedPaddingTop({
      inputHeight,
      paddingTop,
      paddingBottom,
      intrinsicMin,
      contentHeight: effectiveContentHeight,
      firstLineHeight: firstLine.height * verticalScale,
      lineCount: measuredLines.length,
    });
  }, [
    androidIntrinsicHeight?.minHeight,
    editLayoutHeight,
    inputHeight,
    measuredContentHeight,
    measuredLines,
    paddingBottom,
    paddingTop,
    verticalScale,
  ]);

  const pillRows = useMemo(
    () => (hasPills ? mapPillsToMeasuredLines(displayText, pillRanges, measuredLines) : []),
    [displayText, hasPills, measuredLines, pillRanges],
  );

  // Render OrigType via origJsx so attachlyJsx never re-intercepts the wrapped input.
  const nativeInputElement = origJsx(OrigType, {
    ...rest,
    initialValue: initialFormattedRef.current,
    ...(androidIntrinsicHeight !== undefined ? { androidIntrinsicHeight } : {}),
    ref: innerRef,
    style: adjustedInputStyle,
    onChangeText: handleChangeText,
    onSelectionChange: handleSelectionChange,
    onScroll: handleScroll,
    onContentSizeChange: handleContentSizeChange,
    onLayout: handleInputLayout,
  }) as ReactNode;

  return (
    <View style={wrapperStyle} onLayout={handleWrapperLayout}>
      {IS_ANDROID && !fontCalState.converged && probeLineHeight <= 0 ? (
        // Trailing `\n\u200B` forces StaticLayout (not BoringLayout) so line 0 height matches
        // measureText's StaticLayout pitch instead of BoringLayout's inflated top+bottom padding.
        <Text
          accessible={false}
          pointerEvents="none"
          allowFontScaling={allowFontScaling}
          maxFontSizeMultiplier={maxFontSizeMultiplier}
          style={probeTextStyle}
          onTextLayout={handleProbeTextLayout}
        >
          {"Ag\u200B\n\u200B"}
        </Text>
      ) : null}
      {hasPills ? (
        // Android EditText uses BREAK_STRATEGY_SIMPLE (greedy), whereas <Text> defaults to
        // HIGH_QUALITY (Knuth-Plass balancing) which wraps early at punctuation like `.jpg`;
        // trailing `\n\u200B` forces StaticLayout on 1-line drafts so BoringLayout never inflates width.
        <Text
          key={IS_ANDROID && !fontCalState.converged ? `cal-${fontCalState.attempts}` : "cal-ready"}
          accessible={false}
          pointerEvents="none"
          allowFontScaling={allowFontScaling}
          maxFontSizeMultiplier={maxFontSizeMultiplier}
          textBreakStrategy={IS_ANDROID ? "simple" : undefined}
          style={measureTextStyle}
          onTextLayout={handleMeasureTextLayout}
        >
          {IS_ANDROID ? `${displayText}\u200B\n\u200B` : `${displayText}\u200B`}
        </Text>
      ) : null}
      {pillRows.length > 0 ? (
        <View
          pointerEvents="none"
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          style={PILL_CLIP_STYLE}
        >
          {pillRows.map((row) => {
            const metrics = computeNativePillRowMetrics({
              lineY: row.lineY,
              lineHeight: row.lineHeight,
              ascender: row.ascender,
              descender: row.descender,
              capHeight: row.capHeight,
              scaleY: verticalScale,
              isAndroid: IS_ANDROID,
            });
            const originX = inputBox.width > 0 ? inputBox.x : CLIP_BLEED_X;
            return (
              <NativeMeasuredPillRow
                key={`row-${row.lineIndex}`}
                row={row}
                leftOffset={originX + paddingLeft + row.lineX}
                top={CLIP_BLEED_Y + paddingTop + extendedTopOffset + metrics.top - scrollOffsetY}
                height={metrics.height}
                spacerTextStyle={spacerTextStyle}
                palette={palette}
                allowFontScaling={allowFontScaling}
                maxFontSizeMultiplier={maxFontSizeMultiplier}
                overhangRight={COMPOSER_PILL_OVERHANG_RIGHT}
              />
            );
          })}
        </View>
      ) : null}
      {nativeInputElement}
    </View>
  );
});

/**
 * Native iOS & Android sent-message text wrapper that preserves native `<Text selectable>`
 * copy/selection on top while rendering rounded bordered pill `<View>`s behind each `@` mention.
 */
export function AttachlyNativeMessageText({
  OrigType,
  origJsx,
  segments,
  passthroughProps,
}: NativeMessageTextProps) {
  const style = passthroughProps.style as StyleProp<TextStyle>;
  const allowFontScaling =
    typeof passthroughProps.allowFontScaling === "boolean"
      ? passthroughProps.allowFontScaling
      : undefined;
  const maxFontSizeMultiplier =
    typeof passthroughProps.maxFontSizeMultiplier === "number" ||
    passthroughProps.maxFontSizeMultiplier === null
      ? (passthroughProps.maxFontSizeMultiplier as number | null)
      : undefined;
  const origOnTextLayout = passthroughProps.onTextLayout as
    | ((event: NativeSyntheticEvent<TextLayoutEventData>) => void)
    | undefined;
  const origOnTextLayoutRef = useRef(origOnTextLayout);
  origOnTextLayoutRef.current = origOnTextLayout;

  const [measuredLines, setMeasuredLines] = useState<readonly MeasuredTextLine[]>([]);
  const [messageWidth, setMessageWidth] = useState<number>(0);

  const handleMessageWrapperLayout = useCallback((event: LayoutChangeEvent) => {
    const w = event?.nativeEvent?.layout?.width;
    if (typeof w === "number" && Number.isFinite(w) && w > CLIP_BLEED_X * 2) {
      const inner = w - CLIP_BLEED_X * 2;
      setMessageWidth((prev) => (Math.abs(prev - inner) >= 0.5 ? inner : prev));
    }
  }, []);

  const handleTextLayout = useCallback((event: NativeSyntheticEvent<TextLayoutEventData>) => {
    const raw = event?.nativeEvent?.lines;
    if (Array.isArray(raw)) {
      const next = normalizeMeasuredLines(raw);
      setMeasuredLines((prev) => (areMeasuredLinesEqual(prev, next) ? prev : next));
    }
    origOnTextLayoutRef.current?.(event);
  }, []);

  const { displayText, displayPillRanges, displaySegments } = useMemo(() => {
    let raw = "";
    const ranges: Array<{ start: number; end: number }> = [];
    for (const seg of segments) {
      if (seg.kind === "text") {
        raw += seg.text;
      } else {
        const start = raw.length;
        raw += seg.displayLabel;
        ranges.push({ start, end: raw.length });
      }
    }
    const spaced = formatNativePillSpaces(raw, ranges);
    let offset = 0;
    const mappedSegments = segments.map((seg) => {
      if (seg.kind === "text") {
        const len = seg.text.length;
        const text = spaced.slice(offset, offset + len);
        offset += len;
        return { kind: "text" as const, text, key: `msg-txt-${offset}` };
      }
      const len = seg.displayLabel.length;
      const text = spaced.slice(offset, offset + len);
      offset += len;
      return { kind: "pill" as const, text, key: `msg-pill-${seg.start}` };
    });
    return { displayText: spaced, displayPillRanges: ranges, displaySegments: mappedSegments };
  }, [segments]);

  const { spacerTextStyle, palette, pillTintStyle, paddingTop, paddingLeft } = useMemo(() => {
    const flat = StyleSheet.flatten(style) ?? {};
    const mode = resolveNativeThemeMode(style);
    const resolvedPalette = NATIVE_PILL_PALETTE[mode];
    return {
      // Preserve raw `style` in the array so react-native-unistyles v3 dynamic fontSize/fontFamily stays live.
      spacerTextStyle: [style, MESSAGE_SPACER_RESET_STYLE] as StyleProp<TextStyle>,
      palette: resolvedPalette,
      pillTintStyle: { color: resolvedPalette.text } satisfies TextStyle,
      paddingTop: resolvePaddingNumber(flat.paddingTop, flat.paddingVertical, flat.padding, 0),
      paddingLeft: resolvePaddingNumber(
        flat.paddingLeft ?? flat.paddingStart,
        flat.paddingHorizontal,
        flat.padding,
        0,
      ),
    };
  }, [style]);

  const pillRows = useMemo(
    () => mapPillsToMeasuredLines(displayText, displayPillRanges, measuredLines),
    [displayPillRanges, displayText, measuredLines],
  );

  const tintedChildren = useMemo(
    () =>
      displaySegments.map((seg) =>
        seg.kind === "text"
          ? seg.text
          : (origJsx(Text, { style: pillTintStyle, children: seg.text }, seg.key) as ReactNode),
      ),
    [displaySegments, origJsx, pillTintStyle],
  );

  const foregroundElement = origJsx(OrigType, {
    ...passthroughProps,
    onTextLayout: handleTextLayout,
    children: tintedChildren,
  }) as ReactNode;

  return (
    <View style={MESSAGE_WRAPPER_STYLE} onLayout={handleMessageWrapperLayout}>
      {pillRows.length > 0 ? (
        <View
          pointerEvents="none"
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          style={PILL_CLIP_STYLE}
        >
          {pillRows.map((row) => {
            const metrics = computeNativePillRowMetrics({
              lineY: row.lineY,
              lineHeight: row.lineHeight,
              ascender: row.ascender,
              descender: row.descender,
              capHeight: row.capHeight,
              scaleY: 1,
              isAndroid: IS_ANDROID,
            });
            const maxRight =
              messageWidth > 0 ? Math.max(0, messageWidth - paddingLeft - row.lineX) : undefined;
            return (
              <NativeMeasuredPillRow
                key={`row-${row.lineIndex}`}
                row={row}
                leftOffset={CLIP_BLEED_X + paddingLeft + row.lineX}
                top={CLIP_BLEED_Y + paddingTop + metrics.top}
                height={metrics.height}
                spacerTextStyle={spacerTextStyle}
                palette={palette}
                allowFontScaling={allowFontScaling}
                maxFontSizeMultiplier={maxFontSizeMultiplier}
                clampLeftZero
                maxRight={maxRight}
              />
            );
          })}
        </View>
      ) : null}
      {foregroundElement}
    </View>
  );
}
