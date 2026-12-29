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
  computeNativePillRowMetrics,
  computeNativeVerticalScale,
  detectThemeModeFromForeground,
  findPillRanges,
  formatNativePillSpaces,
  mapPillsToMeasuredLines,
  stripNativePillSpaces,
  stripQuotesFromKnownPills,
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
const IS_ANDROID = Platform.OS === "android";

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
  marginVertical: -CLIP_BLEED_Y,
  paddingVertical: CLIP_BLEED_Y,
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

function buildRoundedPillBoxStyle(palette: { fill: string; border: string }): ViewStyle {
  return {
    backgroundColor: palette.fill,
    borderColor: palette.border,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 5,
    // 1px border + 5px padding on each side = 6px overhang; -6px margin keeps horizontal advance exact.
    marginHorizontal: -6,
    paddingVertical: Platform.OS === "ios" ? 1 : 0,
  };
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
  const [editContentHeight, setEditContentHeight] = useState<number>(0);
  const lastStableScaleRef = useRef<number>(1);
  const [measuredLines, setMeasuredLines] = useState<readonly MeasuredTextLine[]>([]);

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
        const prevPills = findPillRanges(prevText, pillLookupRef.current, {
          activeMention: activeMentionRef.current,
        });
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

  const updateInputHeight = useCallback((height: unknown) => {
    if (typeof height === "number" && Number.isFinite(height) && height > 0) {
      setInputHeight((prev) => (Math.abs(prev - height) >= 0.5 ? height : prev));
    }
  }, []);

  const handleInputLayout = useCallback(
    (event: LayoutChangeEvent) => {
      updateInputHeight(event?.nativeEvent?.layout?.height);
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

  const handleMeasureTextLayout = useCallback(
    (event: NativeSyntheticEvent<TextLayoutEventData>) => {
      const raw = event?.nativeEvent?.lines;
      if (!Array.isArray(raw)) return;
      const next = normalizeMeasuredLines(raw);
      setMeasuredLines((prev) => (areMeasuredLinesEqual(prev, next) ? prev : next));
    },
    [],
  );

  const {
    wrapperStyle,
    adjustedInputStyle,
    measureTextStyle,
    spacerTextStyle,
    pillSpacerTextStyle,
    pillBoxStyle,
    paddingTop,
    paddingBottom,
    paddingLeft,
  } = useMemo(() => {
    const flat = StyleSheet.flatten(style) ?? {};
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

    const typography = extractTypographyStyle(flat);
    const measure: TextStyle = {
      ...MEASURE_TEXT_BASE_STYLE,
      ...typography,
      paddingTop: 0,
      paddingBottom: 0,
      paddingLeft: pLeft,
      paddingRight: pRight,
      color: INVISIBLE_NATIVE_TEXT_COLOR,
    };

    const spacer: TextStyle = {
      ...typography,
      color: INVISIBLE_NATIVE_TEXT_COLOR,
    };

    const pillSpacer: TextStyle = {
      ...spacer,
      ...(IS_ANDROID ? { includeFontPadding: false } : {}),
    };

    const mode = resolveNativeThemeMode(style, rest.placeholderTextColor);
    return {
      wrapperStyle: isFullscreen ? FULLSCREEN_WRAPPER_STYLE : COMPACT_WRAPPER_STYLE,
      adjustedInputStyle: [style, explicitPadding],
      measureTextStyle: measure,
      spacerTextStyle: spacer,
      pillSpacerTextStyle: pillSpacer,
      pillBoxStyle: buildRoundedPillBoxStyle(NATIVE_PILL_PALETTE[mode]),
      paddingTop: pTop,
      paddingBottom: pBottom,
      paddingLeft: pLeft,
    };
  }, [multiline, rest.placeholderTextColor, style]);

  const pillRanges = useMemo(
    () =>
      liveText.length > 0 && pillLookup.size > 0
        ? findPillRanges(liveText, pillLookup, { activeMention })
        : [],
    [activeMention, liveText, pillLookup],
  );
  const hasPills = pillRanges.length > 0;
  const displayText = useMemo(
    () => formatNativePillSpaces(liveText, pillRanges),
    [liveText, pillRanges],
  );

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
      setMeasuredLines([]);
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
      {hasPills ? (
        // Match Paseo's own lineMeasurement Text & Fabric ReactEditText default breakStrategy (highQuality)
        // so wrapped line boundaries match PasteInputEditText 1:1.
        <Text
          accessible={false}
          pointerEvents="none"
          allowFontScaling={allowFontScaling}
          maxFontSizeMultiplier={maxFontSizeMultiplier}
          style={measureTextStyle}
          onTextLayout={handleMeasureTextLayout}
        >
          {`${displayText}\u200B`}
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
            const rowPillBoxStyle = metrics.explicitBoxHeight
              ? [pillBoxStyle, { height: metrics.height, justifyContent: "center" as const }]
              : pillBoxStyle;
            return (
              <View
                key={`row-${row.lineIndex}`}
                style={{
                  position: "absolute",
                  left: paddingLeft + row.lineX,
                  paddingLeft: CLIP_BLEED_X,
                  top: CLIP_BLEED_Y + paddingTop + extendedTopOffset + metrics.top - scrollOffsetY,
                  height: metrics.height,
                  width: 4000,
                  flexDirection: "row",
                  alignItems: "center",
                }}
              >
                {row.segments.map((seg) =>
                  seg.kind === "text" ? (
                    <Text
                      key={seg.key}
                      accessible={false}
                      allowFontScaling={allowFontScaling}
                      maxFontSizeMultiplier={maxFontSizeMultiplier}
                      style={spacerTextStyle}
                    >
                      {seg.text}
                    </Text>
                  ) : (
                    <View key={seg.key} style={rowPillBoxStyle}>
                      <Text
                        accessible={false}
                        allowFontScaling={allowFontScaling}
                        maxFontSizeMultiplier={maxFontSizeMultiplier}
                        style={pillSpacerTextStyle}
                      >
                        {seg.text}
                      </Text>
                    </View>
                  ),
                )}
              </View>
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
  const origOnTextLayout = passthroughProps.onTextLayout as
    | ((event: NativeSyntheticEvent<TextLayoutEventData>) => void)
    | undefined;
  const origOnTextLayoutRef = useRef(origOnTextLayout);
  origOnTextLayoutRef.current = origOnTextLayout;

  const [measuredLines, setMeasuredLines] = useState<readonly MeasuredTextLine[]>([]);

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

  const { spacerTextStyle, pillSpacerTextStyle, pillBoxStyle, pillTintStyle, paddingTop, paddingLeft } =
    useMemo(() => {
      const flat = StyleSheet.flatten(style) ?? {};
      const mode = resolveNativeThemeMode(style);
      const palette = NATIVE_PILL_PALETTE[mode];
      const typography = extractTypographyStyle(flat);
      const spacer: TextStyle = {
        ...typography,
        color: INVISIBLE_NATIVE_TEXT_COLOR,
      };
      return {
        spacerTextStyle: spacer,
        pillSpacerTextStyle: {
          ...spacer,
          ...(IS_ANDROID ? { includeFontPadding: false } : {}),
        } satisfies TextStyle,
        pillBoxStyle: buildRoundedPillBoxStyle(palette),
        pillTintStyle: { color: palette.text } satisfies TextStyle,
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
    <View style={MESSAGE_WRAPPER_STYLE}>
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
            const rowPillBoxStyle = metrics.explicitBoxHeight
              ? [pillBoxStyle, { height: metrics.height, justifyContent: "center" as const }]
              : pillBoxStyle;
            return (
              <View
                key={`row-${row.lineIndex}`}
                style={{
                  position: "absolute",
                  left: paddingLeft + row.lineX,
                  paddingLeft: CLIP_BLEED_X,
                  top: CLIP_BLEED_Y + paddingTop + metrics.top,
                  height: metrics.height,
                  width: 4000,
                  flexDirection: "row",
                  alignItems: "center",
                }}
              >
                {row.segments.map((seg) =>
                  seg.kind === "text" ? (
                    <Text
                      key={seg.key}
                      accessible={false}
                      allowFontScaling={allowFontScaling}
                      style={spacerTextStyle}
                    >
                      {seg.text}
                    </Text>
                  ) : (
                    <View key={seg.key} style={rowPillBoxStyle}>
                      <Text
                        accessible={false}
                        allowFontScaling={allowFontScaling}
                        style={pillSpacerTextStyle}
                      >
                        {seg.text}
                      </Text>
                    </View>
                  ),
                )}
              </View>
            );
          })}
        </View>
      ) : null}
      {foregroundElement}
    </View>
  );
}
