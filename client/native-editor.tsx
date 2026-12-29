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
  PixelRatio,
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
  collectComposerPadPositions,
  computeAndroidExtendedPaddingTop,
  computeNativeComposerDisplayBackspace,
  computeNativePillBackspaceEdit,
  computeNativePillBoxFrames,
  computeNativePillRowMetrics,
  computeNativeVerticalScale,
  createInitialAndroidFontScaleCalibration,
  detectThemeModeFromForeground,
  findPillRanges,
  formatComposerPillDisplay,
  inferPostEditCursor,
  mapCanonicalOffsetToDisplay,
  mapDisplayOffsetToCanonical,
  mapPillsToMeasuredLines,
  resolveEditingActiveMention,
  snapNativeComposerSelection,
  stepAndroidFontScaleCalibration,
  stripComposerPillPadSpaces,
  stripNativePillSpaces,
  stripQuotesFromKnownPills,
  type AndroidFontScaleCalibrationState,
  type ComposerPillDisplay,
  type LinePillRow,
  type MeasuredTextLine,
  type MentionRange,
  type PillBoxFrame,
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
  placedPillsRef?: { current: Set<string> };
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
// Net clearance inside Paseo's native `MessagePreview` (`overflow: "scroll"`) so top-line,
// last-line, line-start, and line-end pill borders never get sliced flat at the preview clip edge.
const MESSAGE_HORIZONTAL_CLEARANCE = 5.5;
const MESSAGE_TOP_CLEARANCE = 4;
const MESSAGE_BOTTOM_CLEARANCE = 4;
// Mac-like horizontal pill overhang (1dp border + 3.5dp inner padding) paired with widened ASCII
// boundary spaces so ~1 full space of clear gap remains outside both pill borders.
const PILL_OVERHANG_X = 4.5;
// Compact overhang when a pill is glued directly to punctuation or a non-space character.
const PILL_COMPACT_OVERHANG_X = 2.5;
// Pure-ASCII letterSpacing widening for boundary spaces in sent messages (zero fallback-font drift,
// keeps copy-paste canonical single spaces). Measured via `width("x" + gap + "x") - width("xx")` so
// Android & iOS measure the exact interior inter-glyph advance (never trimming leading edge spacing).
const SENT_GAP_SPACE_STYLE: TextStyle = { letterSpacing: 4 };
const SENT_ADJ_GAP_SPACE_STYLE: TextStyle = { letterSpacing: 8 };
const GAP_MEASURE_ANCHOR_PAIR = "xx";
const GAP_MEASURE_ANCHOR_SIDE = "x";
const IS_ANDROID = Platform.OS === "android";

// Session-scoped Android font-scale calibration shared across composers for the same typography.
const ANDROID_FONT_SCALE_CACHE = new Map<string, number>();
// Bounded cache of measured single-segment text widths keyed by typography signature + text.
const SEGMENT_WIDTH_CACHE = new Map<string, number>();
const MAX_SEGMENT_WIDTH_CACHE = 600;

function readCachedSegmentWidth(key: string): number | undefined {
  return SEGMENT_WIDTH_CACHE.get(key);
}

function writeCachedSegmentWidth(key: string, width: number): void {
  if (SEGMENT_WIDTH_CACHE.size >= MAX_SEGMENT_WIDTH_CACHE) {
    const firstKey = SEGMENT_WIDTH_CACHE.keys().next().value;
    if (firstKey !== undefined) SEGMENT_WIDTH_CACHE.delete(firstKey);
  }
  SEGMENT_WIDTH_CACHE.set(key, width);
}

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
  marginHorizontal: -(CLIP_BLEED_X - MESSAGE_HORIZONTAL_CLEARANCE),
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

function buildSpacerFontSignature(
  spacerTextStyle: StyleProp<TextStyle>,
  allowFontScaling?: boolean,
  maxFontSizeMultiplier?: number | null,
): string {
  const flat = StyleSheet.flatten(spacerTextStyle) ?? {};
  return [
    flat.fontSize ?? "",
    flat.fontFamily ?? "",
    flat.fontWeight ?? "",
    flat.fontStyle ?? "",
    flat.letterSpacing ?? "",
    allowFontScaling ?? "",
    maxFontSizeMultiplier ?? "",
    PixelRatio.getFontScale(),
  ].join("|");
}

interface RulerRun {
  segIndex: number;
  text: string;
  gapKind: "none" | "single" | "adjacent";
  cacheKey: string;
}

function buildRulerRuns(
  segments: LinePillRow["segments"],
  fontSig: string,
  wideSentSpaces: boolean,
): RulerRun[] {
  const runs: RulerRun[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    if (!wideSentSpaces || seg.kind !== "text") {
      runs.push({
        segIndex: i,
        text: seg.text,
        gapKind: "none",
        cacheKey: `${fontSig}\u001F${seg.text}`,
      });
      continue;
    }

    const prevIsPill = i > 0 && segments[i - 1]!.kind === "pill";
    const nextIsPill = i + 1 < segments.length && segments[i + 1]!.kind === "pill";
    if (prevIsPill && nextIsPill && seg.text === " ") {
      runs.push({
        segIndex: i,
        text: " ",
        gapKind: "adjacent",
        cacheKey: `${fontSig}\u001Fg2\u001F `,
      });
      continue;
    }

    let remaining = seg.text;
    if (prevIsPill && remaining.startsWith(" ")) {
      runs.push({
        segIndex: i,
        text: " ",
        gapKind: "single",
        cacheKey: `${fontSig}\u001Fg1\u001F `,
      });
      remaining = remaining.slice(1);
    }
    const hasTrailingGap = nextIsPill && remaining.endsWith(" ");
    const middle = hasTrailingGap ? remaining.slice(0, -1) : remaining;
    if (middle.length > 0) {
      runs.push({
        segIndex: i,
        text: middle,
        gapKind: "none",
        cacheKey: `${fontSig}\u001F${middle}`,
      });
    }
    if (hasTrailingGap) {
      runs.push({
        segIndex: i,
        text: " ",
        gapKind: "single",
        cacheKey: `${fontSig}\u001Fg1\u001F `,
      });
    }
  }
  return runs;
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
  wideSentSpaces?: boolean;
  minLeft?: number;
  maxRight?: number;
}

/**
 * Measures only the segments up to the last pill on a line (ignoring trailing text so typing after
 * a pill triggers zero re-layout) and caches per-run widths keyed by typography + text.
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
  wideSentSpaces = false,
  minLeft,
  maxRight,
}: NativeMeasuredPillRowProps) {
  const fontSig = useMemo(
    () => buildSpacerFontSignature(spacerTextStyle, allowFontScaling, maxFontSizeMultiplier),
    [allowFontScaling, maxFontSizeMultiplier, spacerTextStyle],
  );
  const [, setMeasureTick] = useState(0);
  const lastStableFramesRef = useRef<readonly PillBoxFrame[]>([]);

  const rulerRuns = useMemo(
    () => buildRulerRuns(row.segments, fontSig, wideSentSpaces),
    [fontSig, row.segments, wideSentSpaces],
  );

  const anchorKey = wideSentSpaces ? `${fontSig}\u001Fanchor\u001F${GAP_MEASURE_ANCHOR_PAIR}` : null;
  const anchorWidth = anchorKey ? readCachedSegmentWidth(anchorKey) : 0;

  const missingRuns: RulerRun[] = [];
  const seenMissing = new Set<string>();
  const needsAnchor =
    wideSentSpaces &&
    anchorKey !== null &&
    anchorWidth === undefined &&
    rulerRuns.some((r) => r.gapKind !== "none");
  const segmentWidths = new Array<number | undefined>(row.segments.length).fill(0);
  let hasMissing = needsAnchor;

  for (const run of rulerRuns) {
    const cached = readCachedSegmentWidth(run.cacheKey);
    if (cached === undefined || (run.gapKind !== "none" && anchorWidth === undefined)) {
      hasMissing = true;
      segmentWidths[run.segIndex] = undefined;
      if (cached === undefined && !seenMissing.has(run.cacheKey)) {
        seenMissing.add(run.cacheKey);
        missingRuns.push(run);
      }
    } else if (segmentWidths[run.segIndex] !== undefined) {
      const effectiveWidth =
        run.gapKind !== "none" && anchorWidth !== undefined
          ? Math.max(0, cached - anchorWidth)
          : cached;
      segmentWidths[run.segIndex] = segmentWidths[run.segIndex]! + effectiveWidth;
    }
  }

  let frames: readonly PillBoxFrame[];
  if (!hasMissing) {
    frames = computeNativePillBoxFrames({
      segments: row.segments,
      segmentWidths,
      overhangX: PILL_OVERHANG_X,
      compactOverhangX: PILL_COMPACT_OVERHANG_X,
      lineText: row.lineText,
      minLeft,
      maxRight,
    });
    lastStableFramesRef.current = frames;
  } else {
    // Keep previously measured pill boxes visible for the single frame while a new prefix measures
    // so pills never flicker or vanish while typing.
    frames = lastStableFramesRef.current;
  }

  const handleSegmentLayout = useCallback((cacheKey: string, event: LayoutChangeEvent) => {
    const w = event?.nativeEvent?.layout?.width;
    if (typeof w !== "number" || !Number.isFinite(w) || w < 0) return;
    const prev = readCachedSegmentWidth(cacheKey);
    if (prev !== undefined && Math.abs(prev - w) < 0.25) return;
    writeCachedSegmentWidth(cacheKey, w);
    setMeasureTick((n) => n + 1);
  }, []);

  return (
    <>
      {missingRuns.length > 0 || needsAnchor ? (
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
          {needsAnchor && anchorKey ? (
            <Text
              key={anchorKey}
              accessible={false}
              allowFontScaling={allowFontScaling}
              maxFontSizeMultiplier={maxFontSizeMultiplier}
              style={spacerTextStyle}
              onLayout={(event) => handleSegmentLayout(anchorKey, event)}
            >
              {GAP_MEASURE_ANCHOR_PAIR}
            </Text>
          ) : null}
          {missingRuns.map((run) => {
            if (run.gapKind !== "none") {
              const gapStyle =
                run.gapKind === "adjacent" ? SENT_ADJ_GAP_SPACE_STYLE : SENT_GAP_SPACE_STYLE;
              return (
                <Text
                  key={run.cacheKey}
                  accessible={false}
                  allowFontScaling={allowFontScaling}
                  maxFontSizeMultiplier={maxFontSizeMultiplier}
                  style={spacerTextStyle}
                  onLayout={(event) => handleSegmentLayout(run.cacheKey, event)}
                >
                  {GAP_MEASURE_ANCHOR_SIDE}
                  <Text style={gapStyle}>{run.text}</Text>
                  {GAP_MEASURE_ANCHOR_SIDE}
                </Text>
              );
            }
            return (
              <Text
                key={run.cacheKey}
                accessible={false}
                allowFontScaling={allowFontScaling}
                maxFontSizeMultiplier={maxFontSizeMultiplier}
                style={spacerTextStyle}
                onLayout={(event) => handleSegmentLayout(run.cacheKey, event)}
              >
                {run.text}
              </Text>
            );
          })}
        </View>
      ) : null}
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
 * Mac-spaced neutral-grey pill `<View>`s and enforcing solid-block atomic pill cursor behavior.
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
    placedPillsRef,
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

  const rawInitialValue = typeof rest.initialValue === "string" ? rest.initialValue : "";
  const initialCanonical = useMemo(() => {
    const normalized = stripNativePillSpaces(rawInitialValue);
    if (!normalized || pillLookup.size === 0) return normalized;
    return stripComposerPillPadSpaces(normalized, findPillRanges(normalized, pillLookup));
  }, [pillLookup, rawInitialValue]);

  const initialDisplayRef = useRef<ComposerPillDisplay | null>(null);
  if (initialDisplayRef.current === null) {
    const initialPills =
      initialCanonical.length > 0 && pillLookup.size > 0
        ? findPillRanges(initialCanonical, pillLookup, { activeMention })
        : [];
    initialDisplayRef.current = formatComposerPillDisplay(initialCanonical, initialPills);
  }

  const multiline = rest.multiline !== false;
  const allowFontScaling =
    typeof rest.allowFontScaling === "boolean" ? rest.allowFontScaling : undefined;
  const maxFontSizeMultiplier =
    typeof rest.maxFontSizeMultiplier === "number" || rest.maxFontSizeMultiplier === null
      ? rest.maxFontSizeMultiplier
      : undefined;

  const innerRef = useRef<EditingTextInputHandleLike | null>(null);
  const displaySelectionRef = useRef<{ start: number; end: number }>({
    start: initialDisplayRef.current.displayText.length,
    end: initialDisplayRef.current.displayText.length,
  });
  const nativeDisplayTextRef = useRef<string>(initialDisplayRef.current.displayText);
  const skipEchoTextRef = useRef<string | null>(null);

  const [localText, setLocalText] = useState<string>(initialCanonical);
  const [scrollOffsetY, setScrollOffsetY] = useState<number>(0);
  const [inputHeight, setInputHeight] = useState<number>(0);
  const [inputBox, setInputBox] = useState<{ x: number; width: number }>({
    x: CLIP_BLEED_X,
    width: 0,
  });
  const [editContentHeight, setEditContentHeight] = useState<number>(0);
  const lastStableScaleRef = useRef<number>(1);
  // Tracks pills already rendered on screen so tapping a pill's edge keeps it solid & atomic.
  const localRenderedPillKeysRef = useRef<Set<string>>(new Set());
  const renderedPillKeysRef = placedPillsRef ?? localRenderedPillKeysRef;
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
    const fontConfigKey = `${baseFontSize}:${String(typography.fontFamily ?? "")}:${String(allowFontScaling ?? "")}:${String(maxFontSizeMultiplier ?? "")}:${PixelRatio.getFontScale()}`;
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
    setFontCalState(
      cached !== undefined
        ? { ...createInitialAndroidFontScaleCalibration(cached), converged: true }
        : createInitialAndroidFontScaleCalibration(1),
    );
  }, [baseTypographyInfo.fontConfigKey]);

  const syncedExternalText = useSyncExternalStore(
    textSource ? textSource.subscribe : NOOP_SUBSCRIBE,
    textSource ? textSource.getSnapshot : EMPTY_SNAPSHOT,
    textSource ? textSource.getSnapshot : EMPTY_SNAPSHOT,
  );
  const rawExternalText = textSource ? syncedExternalText : localText;
  const liveText = stripNativePillSpaces(rawExternalText);

  const canonicalPillRanges = useMemo(() => {
    if (liveText.length === 0 || pillLookup.size === 0) return [];
    const all = findPillRanges(liveText, pillLookup);
    if (!activeMention) return all;
    return all.filter(
      (pill) =>
        !(pill.start < activeMention.end && activeMention.start < pill.end) ||
        renderedPillKeysRef.current.has(`${pill.start}:${pill.rawToken}`),
    );
  }, [activeMention, liveText, pillLookup, renderedPillKeysRef]);

  renderedPillKeysRef.current.clear();
  for (const pill of canonicalPillRanges) {
    renderedPillKeysRef.current.add(`${pill.start}:${pill.rawToken}`);
  }

  const formattedDisplay = useMemo(
    () => formatComposerPillDisplay(liveText, canonicalPillRanges),
    [canonicalPillRanges, liveText],
  );
  const displayText = formattedDisplay.displayText;
  const hasPills = formattedDisplay.pills.length > 0;

  const liveTextRef = useRef<string>(liveText);
  liveTextRef.current = liveText;
  const formattedDisplayRef = useRef<ComposerPillDisplay>(formattedDisplay);
  formattedDisplayRef.current = formattedDisplay;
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
    if (!textSource && initialCanonical !== liveTextRef.current) {
      liveTextRef.current = initialCanonical;
      setLocalText(initialCanonical);
    }
  }, [initialCanonical, textSource]);

  // Sync native EditText whenever display pad spaces change outside handleChangeText (e.g.
  // cold-start hydration, synced Mac draft, or newly pillified token).
  useEffect(() => {
    if (displayText === nativeDisplayTextRef.current) return;
    const prevDisplay = nativeDisplayTextRef.current;
    const prevPills =
      pillLookupRef.current.size > 0 ? findPillRanges(prevDisplay, pillLookupRef.current) : [];
    const prevPadPositions = collectComposerPadPositions(prevDisplay, prevPills);
    const prevStripped = stripComposerPillPadSpaces(prevDisplay, prevPills);
    if (prevStripped !== liveText) return;
    const prevSel = displaySelectionRef.current;
    const canonStart = mapDisplayOffsetToCanonical(prevSel.start, prevPadPositions);
    const canonEnd = mapDisplayOffsetToCanonical(prevSel.end, prevPadPositions);
    const nextStart = mapCanonicalOffsetToDisplay(canonStart, formattedDisplay);
    const nextEnd = mapCanonicalOffsetToDisplay(canonEnd, formattedDisplay);
    const nextSel = { start: nextStart, end: Math.max(nextStart, nextEnd) };
    nativeDisplayTextRef.current = displayText;
    skipEchoTextRef.current = displayText;
    displaySelectionRef.current = nextSel;
    innerRef.current?.replaceText(displayText, nextSel);
  }, [displayText, formattedDisplay, liveText]);

  useEffect(() => {
    if (liveText.length === 0) {
      renderedPillKeysRef.current.clear();
      if (scrollOffsetY !== 0) setScrollOffsetY(0);
      if (editContentHeight !== 0) setEditContentHeight(0);
    }
  }, [editContentHeight, liveText.length, renderedPillKeysRef, scrollOffsetY]);

  // Strip surrounding quotes from known `@"..."` attachment tokens (e.g. drafts synced from Mac)
  // so mobile pills render cleanly as `@file name.png` without visible quotes.
  useEffect(() => {
    if (pillLookup.size === 0 || !liveText.includes('@"')) return;
    const curSel = displaySelectionRef.current;
    const canonSel = {
      start: mapDisplayOffsetToCanonical(curSel.start, formattedDisplayRef.current.padPositions),
      end: mapDisplayOffsetToCanonical(curSel.end, formattedDisplayRef.current.padPositions),
    };
    const normalized = stripQuotesFromKnownPills({
      text: liveText,
      lookup: pillLookup,
      activeMention,
      selection: canonSel,
    });
    if (!normalized.changed) return;
    const nextPills = findPillRanges(normalized.text, pillLookup, { activeMention });
    const nextFormatted = formatComposerPillDisplay(normalized.text, nextPills);
    const nextStart = mapCanonicalOffsetToDisplay(normalized.selection.start, nextFormatted);
    const nextEnd = mapCanonicalOffsetToDisplay(normalized.selection.end, nextFormatted);
    const nextDisplaySel = { start: nextStart, end: Math.max(nextStart, nextEnd) };
    liveTextRef.current = normalized.text;
    nativeDisplayTextRef.current = nextFormatted.displayText;
    skipEchoTextRef.current = nextFormatted.displayText;
    displaySelectionRef.current = nextDisplaySel;
    if (!textSource) setLocalText(normalized.text);
    innerRef.current?.replaceText(nextFormatted.displayText, nextDisplaySel);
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
      const curDisplay = formattedDisplayRef.current;
      let effectiveDisplaySel = sel;

      if (sel && typeof sel.start === "number" && typeof sel.end === "number") {
        const snapped = snapNativeComposerSelection({
          selection: sel,
          prevSelection: displaySelectionRef.current,
          pills: curDisplay.pills,
        });
        effectiveDisplaySel = { start: snapped.start, end: snapped.end };
        displaySelectionRef.current = effectiveDisplaySel;
        if (snapped.snapped) {
          innerRef.current?.setSelection(effectiveDisplaySel);
        }
      }

      if (effectiveDisplaySel) {
        const canonStart = mapDisplayOffsetToCanonical(
          effectiveDisplaySel.start,
          curDisplay.padPositions,
        );
        const canonEnd = mapDisplayOffsetToCanonical(
          effectiveDisplaySel.end,
          curDisplay.padPositions,
        );
        onSelectionChangeRef.current?.({
          ...event,
          nativeEvent: {
            ...event.nativeEvent,
            selection: { start: canonStart, end: Math.max(canonStart, canonEnd) },
            ...(typeof event?.nativeEvent?.text === "string"
              ? { text: liveTextRef.current }
              : {}),
          },
        });
        return;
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
      getText: () => {
        const raw = stripNativePillSpaces(innerRef.current?.getText() ?? nativeDisplayTextRef.current);
        if (!raw || pillLookupRef.current.size === 0) return raw;
        return stripComposerPillPadSpaces(raw, findPillRanges(raw, pillLookupRef.current));
      },
      replaceText: (
        nextText: string,
        selection?: { start: number; end: number },
        options?: unknown,
      ) => {
        const normalized = stripNativePillSpaces(nextText);
        const canonical =
          normalized.length > 0 && pillLookupRef.current.size > 0
            ? stripComposerPillPadSpaces(normalized, findPillRanges(normalized, pillLookupRef.current))
            : normalized;
        const nextPills =
          canonical.length > 0 && pillLookupRef.current.size > 0
            ? findPillRanges(canonical, pillLookupRef.current)
            : [];
        const nextFormatted = formatComposerPillDisplay(canonical, nextPills);
        const mappedSelection = selection
          ? {
              start: mapCanonicalOffsetToDisplay(selection.start, nextFormatted),
              end: mapCanonicalOffsetToDisplay(selection.end, nextFormatted),
            }
          : undefined;
        liveTextRef.current = canonical;
        nativeDisplayTextRef.current = nextFormatted.displayText;
        skipEchoTextRef.current = nextFormatted.displayText;
        if (mappedSelection) displaySelectionRef.current = mappedSelection;
        if (!textSource) setLocalText(canonical);
        if (canonical.length === 0) setScrollOffsetY(0);
        (
          innerRef.current?.replaceText as
            | ((text: string, sel?: { start: number; end: number }, opts?: unknown) => void)
            | undefined
        )?.(nextFormatted.displayText, mappedSelection, options);
      },
      setSelection: (selection: { start: number; end: number }) => {
        const curDisplay = formattedDisplayRef.current;
        const mapped = {
          start: mapCanonicalOffsetToDisplay(selection.start, curDisplay),
          end: mapCanonicalOffsetToDisplay(selection.end, curDisplay),
        };
        const snapped = snapNativeComposerSelection({
          selection: mapped,
          prevSelection: displaySelectionRef.current,
          pills: curDisplay.pills,
        });
        displaySelectionRef.current = { start: snapped.start, end: snapped.end };
        innerRef.current?.setSelection({ start: snapped.start, end: snapped.end });
      },
      reset: () => {
        liveTextRef.current = "";
        nativeDisplayTextRef.current = "";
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
    [lastInsertedPillEndRef, renderedPillKeysRef, textSource],
  );

  const handleChangeText = useCallback(
    (rawNextText: string) => {
      if (skipEchoTextRef.current !== null && rawNextText === skipEchoTextRef.current) {
        skipEchoTextRef.current = null;
        nativeDisplayTextRef.current = rawNextText;
        return;
      }
      skipEchoTextRef.current = null;

      const prevDisplay = nativeDisplayTextRef.current;
      const prevFormatted = formattedDisplayRef.current;
      const nextRaw = stripNativePillSpaces(rawNextText);

      // 1. Handle single-character Backspace directly on the padded display string for atomic
      //    pill deletion and clean space removal immediately before a pill.
      if (prevFormatted.pills.length > 0 && nextRaw.length === prevDisplay.length - 1) {
        const curSel = displaySelectionRef.current;
        const collapsedCursor = curSel.start === curSel.end ? curSel.start : null;
        const displayEdit = computeNativeComposerDisplayBackspace({
          prevDisplay,
          nextDisplay: nextRaw,
          prevPills: prevFormatted.pills,
          prevCursor: collapsedCursor,
        });
        if (displayEdit) {
          const editedPills =
            pillLookupRef.current.size > 0
              ? findPillRanges(displayEdit.displayText, pillLookupRef.current)
              : [];
          const canonical = stripComposerPillPadSpaces(displayEdit.displayText, editedPills);
          const nextCanonicalPills =
            canonical.length > 0 && pillLookupRef.current.size > 0
              ? findPillRanges(canonical, pillLookupRef.current)
              : [];
          const editedPads = collectComposerPadPositions(displayEdit.displayText, editedPills);
          const nextFormatted = formatComposerPillDisplay(canonical, nextCanonicalPills);
          const canonCursor = mapDisplayOffsetToCanonical(displayEdit.cursor, editedPads);
          const nextDisplayCursor = mapCanonicalOffsetToDisplay(canonCursor, nextFormatted);
          liveTextRef.current = canonical;
          nativeDisplayTextRef.current = nextFormatted.displayText;
          skipEchoTextRef.current = nextFormatted.displayText;
          displaySelectionRef.current = { start: nextDisplayCursor, end: nextDisplayCursor };
          lastInsertedPillEndRef.current = null;
          if (!textSource) setLocalText(canonical);
          if (canonical.length === 0) setScrollOffsetY(0);
          innerRef.current?.replaceText(nextFormatted.displayText, {
            start: nextDisplayCursor,
            end: nextDisplayCursor,
          });
          onChangeTextRef.current?.(canonical);
          onSelectionChangeRef.current?.({
            nativeEvent: {
              selection: { start: canonCursor, end: canonCursor },
              text: canonical,
            },
          });
          return;
        }
      }

      // 2. Fallback canonical atomic backspace when no display pads were active.
      const prevCanonical = liveTextRef.current;
      const rawActive = activeMentionRef.current
        ? {
            start: mapCanonicalOffsetToDisplay(activeMentionRef.current.start, prevFormatted),
            end: mapCanonicalOffsetToDisplay(activeMentionRef.current.end, prevFormatted),
            query: activeMentionRef.current.query,
          }
        : null;
      const resolvedRawActive = resolveEditingActiveMention({
        source: nextRaw,
        activeMention: rawActive,
        prevSource: prevDisplay,
      });
      const allRawPills =
        pillLookupRef.current.size > 0 ? findPillRanges(nextRaw, pillLookupRef.current) : [];
      const detectedRawPills = resolvedRawActive
        ? allRawPills.filter((pill) => {
            if (!(pill.start < resolvedRawActive.end && resolvedRawActive.start < pill.end)) {
              return true;
            }
            const approxCanonStart = mapDisplayOffsetToCanonical(
              pill.start,
              prevFormatted.padPositions,
            );
            return renderedPillKeysRef.current.has(`${approxCanonStart}:${pill.rawToken}`);
          })
        : allRawPills;
      const nextCanonical = stripComposerPillPadSpaces(nextRaw, detectedRawPills);

      if (
        prevFormatted.pills.length === 0 &&
        pillLookupRef.current.size > 0 &&
        nextCanonical.length === prevCanonical.length - 1
      ) {
        const active = activeMentionRef.current;
        const allPrevPills = findPillRanges(prevCanonical, pillLookupRef.current);
        const prevPills = allPrevPills.filter(
          (pill) =>
            !active ||
            !(pill.start < active.end && active.start < pill.end) ||
            renderedPillKeysRef.current.has(`${pill.start}:${pill.rawToken}`),
        );
        const deleted = computeNativePillBackspaceEdit({
          prevText: prevCanonical,
          nextText: nextCanonical,
          prevPills,
          justInsertedEnd: lastInsertedPillEndRef.current,
        });
        if (deleted) {
          const remainingPills =
            deleted.text.length > 0
              ? findPillRanges(deleted.text, pillLookupRef.current)
              : [];
          const nextFormatted = formatComposerPillDisplay(deleted.text, remainingPills);
          const nextDisplayCursor = mapCanonicalOffsetToDisplay(deleted.cursor, nextFormatted);
          liveTextRef.current = deleted.text;
          nativeDisplayTextRef.current = nextFormatted.displayText;
          skipEchoTextRef.current = nextFormatted.displayText;
          displaySelectionRef.current = { start: nextDisplayCursor, end: nextDisplayCursor };
          lastInsertedPillEndRef.current = null;
          if (!textSource) setLocalText(deleted.text);
          if (deleted.text.length === 0) setScrollOffsetY(0);
          innerRef.current?.replaceText(nextFormatted.displayText, {
            start: nextDisplayCursor,
            end: nextDisplayCursor,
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

      // 3. Normal edit: update canonical text. If pad spaces changed (e.g. typing right at a
      //    pill's outer edge), restore pad spaces synchronously using the exact diff-inferred
      //    cursor so Gboard IME stays completely untouched during normal typing elsewhere.
      const resolvedCanonActive = resolveEditingActiveMention({
        source: nextCanonical,
        activeMention: activeMentionRef.current,
        prevSource: prevCanonical,
      });
      const allNextCanonicalPills =
        nextCanonical.length > 0 && pillLookupRef.current.size > 0
          ? findPillRanges(nextCanonical, pillLookupRef.current)
          : [];
      const nextCanonicalPills = resolvedCanonActive
        ? allNextCanonicalPills.filter(
            (pill) =>
              !(pill.start < resolvedCanonActive.end && resolvedCanonActive.start < pill.end) ||
              renderedPillKeysRef.current.has(`${pill.start}:${pill.rawToken}`),
          )
        : allNextCanonicalPills;
      const nextFormatted = formatComposerPillDisplay(nextCanonical, nextCanonicalPills);
      liveTextRef.current = nextCanonical;
      lastInsertedPillEndRef.current = null;
      if (!textSource) setLocalText(nextCanonical);
      if (nextCanonical.length === 0) setScrollOffsetY(0);

      if (nextFormatted.displayText !== nextRaw) {
        const rawCursor = inferPostEditCursor(
          prevDisplay,
          nextRaw,
          displaySelectionRef.current.end,
        );
        const rawPads = collectComposerPadPositions(nextRaw, detectedRawPills);
        const canonCursor = mapDisplayOffsetToCanonical(rawCursor, rawPads);
        const nextDisplayCursor = mapCanonicalOffsetToDisplay(canonCursor, nextFormatted);
        nativeDisplayTextRef.current = nextFormatted.displayText;
        skipEchoTextRef.current = nextFormatted.displayText;
        displaySelectionRef.current = { start: nextDisplayCursor, end: nextDisplayCursor };
        innerRef.current?.replaceText(nextFormatted.displayText, {
          start: nextDisplayCursor,
          end: nextDisplayCursor,
        });
        onChangeTextRef.current?.(nextCanonical);
        onSelectionChangeRef.current?.({
          nativeEvent: {
            selection: { start: canonCursor, end: canonCursor },
            text: nextCanonical,
          },
        });
        return;
      }

      nativeDisplayTextRef.current = nextRaw;
      onChangeTextRef.current?.(nextCanonical);
    },
    [lastInsertedPillEndRef, renderedPillKeysRef, textSource],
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
      const nextW = event?.nativeEvent?.contentSize?.width;
      // Ignore Android's transient pre-layout width=0 single-line height on multi-line drafts.
      const isTransientZeroWidth =
        IS_ANDROID && liveTextRef.current.length > 0 && (!Number.isFinite(nextW) || (nextW ?? 0) <= 0);
      if (!isTransientZeroWidth && typeof nextH === "number" && Number.isFinite(nextH) && nextH > 0) {
        setEditContentHeight((prev) => (Math.abs(prev - nextH) >= 0.25 ? nextH : prev));
      }
      onContentSizeChangeRef.current?.(event);
    },
    [],
  );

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

  const displayTextRef = useRef<string>(displayText);
  displayTextRef.current = displayText;
  const effectiveFontSizeRef = useRef<number>(effectiveMeasureFontSizeNum);
  effectiveFontSizeRef.current = effectiveMeasureFontSizeNum;

  const handleMeasureTextLayout = useCallback(
    (event: NativeSyntheticEvent<TextLayoutEventData>) => {
      const raw = event?.nativeEvent?.lines;
      if (!Array.isArray(raw)) return;
      // Strip the synthetic trailing `\n ` ASCII sentinel line used on Android to force StaticLayout.
      const trimmed =
        IS_ANDROID && raw.length > 1 && raw[raw.length - 1]?.text === " "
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

    const spacer: TextStyle = {
      ...calibratedTypography,
      color: INVISIBLE_NATIVE_TEXT_COLOR,
    };

    const mode = resolveNativeThemeMode(style, rest.placeholderTextColor);
    return {
      wrapperStyle: isFullscreen ? FULLSCREEN_WRAPPER_STYLE : COMPACT_WRAPPER_STYLE,
      adjustedInputStyle: [style, explicitPadding],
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

  // Converge Android measureText fontSize against PasteInputEditText's live DynamicLayout height
  // (e.g. 14sp vs 15sp on RN Fabric PasteInput) so wrapped breaks & pill positions lock 1:1.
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
      baseFontSize: baseTypographyInfo.baseFontSize,
    });
    if (next !== fontCalState) {
      if (next.converged) {
        ANDROID_FONT_SCALE_CACHE.set(baseTypographyInfo.fontConfigKey, next.scale);
      }
      setFontCalState(next);
    }
  }, [
    baseTypographyInfo.baseFontSize,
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
    () => (hasPills ? mapPillsToMeasuredLines(displayText, formattedDisplay.pills, measuredLines) : []),
    [displayText, formattedDisplay.pills, hasPills, measuredLines],
  );

  // Render OrigType via origJsx so attachlyJsx never re-intercepts the wrapped input.
  // Lock both PasteInputEditText and measureText to Android's native EditText `simple` break
  // strategy so line wraps stay 1:1 across mount, focus, live edits, and replaceText.
  const nativeInputElement = origJsx(OrigType, {
    ...rest,
    initialValue: initialDisplayRef.current.displayText,
    ...(androidIntrinsicHeight !== undefined ? { androidIntrinsicHeight } : {}),
    ...(IS_ANDROID ? { textBreakStrategy: "simple" } : {}),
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
      {hasPills ? (
        // Trailing pure-ASCII `\n ` forces StaticLayout on 1-line drafts with zero fallback-font drift.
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
          {IS_ANDROID ? `${displayText}\n ` : `${displayText}\u200B`}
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
              />
            );
          })}
        </View>
      ) : null}
      {nativeInputElement}
    </View>
  );
});

type SentDisplayPart =
  | { kind: "text"; text: string; key: string }
  | { kind: "gap"; text: " "; key: string }
  | { kind: "gap2"; text: " "; key: string }
  | { kind: "pill"; text: string; key: string };

/**
 * Native iOS & Android sent-message text wrapper that preserves native `<Text selectable>`
 * copy/selection on top while rendering Mac-spaced rounded bordered pill `<View>`s behind each
 * `@` mention (using pure-ASCII `letterSpacing` on boundary spaces so copy stays single-spaced
 * and line height stays uniform with zero fallback-font drift).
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

  const { displayText, displayPillRanges, displayParts } = useMemo(() => {
    let raw = "";
    const ranges: Array<{ start: number; end: number }> = [];
    const parts: SentDisplayPart[] = [];

    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i]!;
      if (seg.kind === "pill") {
        const start = raw.length;
        const text = seg.displayLabel;
        raw += text;
        ranges.push({ start, end: raw.length });
        parts.push({ kind: "pill", text, key: `msg-pill-${seg.start}` });
        continue;
      }

      const text = stripNativePillSpaces(seg.text);
      raw += text;
      const prevIsPill = i > 0 && segments[i - 1]!.kind === "pill";
      const nextIsPill = i + 1 < segments.length && segments[i + 1]!.kind === "pill";

      if (prevIsPill && nextIsPill && text === " ") {
        parts.push({ kind: "gap2", text: " ", key: `msg-gap2-${i}` });
        continue;
      }

      let remaining = text;
      if (prevIsPill && remaining.startsWith(" ")) {
        parts.push({ kind: "gap", text: " ", key: `msg-gapl-${i}` });
        remaining = remaining.slice(1);
      }
      const hasTrailingGap = nextIsPill && remaining.endsWith(" ");
      const middle = hasTrailingGap ? remaining.slice(0, -1) : remaining;
      if (middle.length > 0) {
        parts.push({ kind: "text", text: middle, key: `msg-txt-${i}` });
      }
      if (hasTrailingGap) {
        parts.push({ kind: "gap", text: " ", key: `msg-gapr-${i}` });
      }
    }
    return { displayText: raw, displayPillRanges: ranges, displayParts: parts };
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
      displayParts.map((part) => {
        if (part.kind === "text") return part.text;
        if (part.kind === "gap") {
          return origJsx(Text, { style: SENT_GAP_SPACE_STYLE, children: part.text }, part.key) as ReactNode;
        }
        if (part.kind === "gap2") {
          return origJsx(Text, { style: SENT_ADJ_GAP_SPACE_STYLE, children: part.text }, part.key) as ReactNode;
        }
        return origJsx(Text, { style: pillTintStyle, children: part.text }, part.key) as ReactNode;
      }),
    [displayParts, origJsx, pillTintStyle],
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
            const minLeft = -(MESSAGE_HORIZONTAL_CLEARANCE - 0.5) - paddingLeft - row.lineX;
            const maxRight =
              messageWidth > 0
                ? Math.max(
                    0,
                    messageWidth + (MESSAGE_HORIZONTAL_CLEARANCE - 0.5) - paddingLeft - row.lineX,
                  )
                : undefined;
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
                wideSentSpaces
                minLeft={minLeft}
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
