import {
  createElement,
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
  type NativeSyntheticEvent,
  type StyleProp,
  type TextInputScrollEventData,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import {
  computeNativePillBackspaceEdit,
  detectThemeModeFromForeground,
  findPillRanges,
  segmentTextWithPills,
  type MentionRange,
  type PillDescriptor,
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
  placeholderTextColor?: string;
  style?: StyleProp<TextStyle>;
  onChangeText?: (nextText: string) => void;
  onSelectionChange?: (event: {
    nativeEvent: {
      selection: { start: number; end: number };
      text?: string;
    };
  }) => void;
  onScroll?: (event: NativeSyntheticEvent<TextInputScrollEventData>) => void;
  pillLookup: ReadonlyMap<string, PillDescriptor>;
  activeMention: MentionRange | null;
  lastInsertedPillEndRef: { current: number | null };
  textSource?: NativeComposerTextSource | null;
}

// Non-zero 1/255 alpha avoids Android Fabric treating `transparent` (0) as unset inherited color.
const INVISIBLE_NATIVE_TEXT_COLOR = "rgba(0, 0, 0, 0.005)";
const NOOP_SUBSCRIBE = () => () => {};
const EMPTY_SNAPSHOT = () => "";

const NATIVE_PILL_PALETTE = {
  dark: {
    fill: "rgba(148, 163, 184, 0.24)",
    text: "#e2e8f0",
  },
  light: {
    fill: "rgba(100, 116, 139, 0.17)",
    text: "#334155",
  },
} as const;

const MIRROR_CLIP_STYLE: ViewStyle = {
  ...StyleSheet.absoluteFillObject,
  overflow: "hidden",
};

const COMPACT_WRAPPER_STYLE: ViewStyle = {
  position: "relative",
  width: "100%",
  flexShrink: 1,
};

const FULLSCREEN_WRAPPER_STYLE: ViewStyle = {
  position: "relative",
  width: "100%",
  flex: 1,
  minHeight: 0,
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

export function buildNativeMessagePillStyle(style: StyleProp<TextStyle>): TextStyle {
  const flat = StyleSheet.flatten(style);
  const mode = resolveNativeThemeMode(style);
  const palette = NATIVE_PILL_PALETTE[mode];
  const baseFontSize = typeof flat?.fontSize === "number" ? flat.fontSize : undefined;
  return {
    backgroundColor: palette.fill,
    color: palette.text,
    fontFamily: Platform.OS === "ios" ? "Menlo" : "monospace",
    fontWeight: "500",
    ...(baseFontSize !== undefined
      ? { fontSize: Math.max(11, Math.round(baseFontSize * 0.92)) }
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

/**
 * Native iOS & Android composer wrapper that keeps Paseo's real PasteInput/TextInput on top
 * (preserving Gboard/iOS IME, paste, cursor, and selection) while rendering pixel-aligned
 * neutral-grey pill highlights behind confirmed `@` attachment tags and supporting atomic backspace.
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
    style,
    ...rest
  } = props;

  const initialValue = typeof rest.initialValue === "string" ? rest.initialValue : "";
  const multiline = rest.multiline !== false;
  const allowFontScaling = typeof rest.allowFontScaling === "boolean" ? rest.allowFontScaling : undefined;

  const innerRef = useRef<EditingTextInputHandleLike | null>(null);
  const [localText, setLocalText] = useState<string>(initialValue);
  const [scrollOffsetY, setScrollOffsetY] = useState<number>(0);

  const syncedExternalText = useSyncExternalStore(
    textSource ? textSource.subscribe : NOOP_SUBSCRIBE,
    textSource ? textSource.getSnapshot : EMPTY_SNAPSHOT,
    textSource ? textSource.getSnapshot : EMPTY_SNAPSHOT,
  );
  const liveText = textSource ? syncedExternalText : localText;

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

  useEffect(() => {
    if (!textSource && initialValue !== liveTextRef.current) {
      liveTextRef.current = initialValue;
      setLocalText(initialValue);
    }
  }, [initialValue, textSource]);

  useEffect(() => {
    if (liveText.length === 0 && scrollOffsetY !== 0) {
      setScrollOffsetY(0);
    }
  }, [liveText.length, scrollOffsetY]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => innerRef.current?.focus(),
      blur: () => innerRef.current?.blur(),
      isFocused: () => innerRef.current?.isFocused() ?? false,
      getText: () => innerRef.current?.getText() ?? liveTextRef.current,
      replaceText: (nextText: string, selection?: { start: number; end: number }, options?: unknown) => {
        liveTextRef.current = nextText;
        if (!textSource) setLocalText(nextText);
        if (nextText.length === 0) setScrollOffsetY(0);
        (
          innerRef.current?.replaceText as
            | ((text: string, sel?: { start: number; end: number }, opts?: unknown) => void)
            | undefined
        )?.(nextText, selection, options);
      },
      setSelection: (selection: { start: number; end: number }) => {
        innerRef.current?.setSelection(selection);
      },
      reset: () => {
        liveTextRef.current = "";
        if (!textSource) setLocalText("");
        setScrollOffsetY(0);
        lastInsertedPillEndRef.current = null;
        innerRef.current?.reset();
      },
      getNativeRef: () => innerRef.current?.getNativeRef() ?? null,
    }),
    [lastInsertedPillEndRef, textSource],
  );

  const handleChangeText = useCallback(
    (nextText: string) => {
      const prevText = liveTextRef.current;
      // Ignore re-entrant native echo after programmatic atomic pill deletion.
      if (nextText === prevText) {
        return;
      }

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
          liveTextRef.current = deleted.text;
          lastInsertedPillEndRef.current = null;
          if (!textSource) setLocalText(deleted.text);
          if (deleted.text.length === 0) setScrollOffsetY(0);
          innerRef.current?.replaceText(deleted.text, {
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

  const { wrapperStyle, adjustedInputStyle, mirrorTextStyle, pillFill } = useMemo(() => {
    const flat = StyleSheet.flatten(style) ?? {};
    const isFullscreen = flat.flex === 1 || flat.height === "100%";
    // Match iOS TextInput's default multiline `paddingTop: 5` and disable Android theme EditText padding.
    const defaultTop = Platform.OS === "ios" && multiline ? 5 : 0;
    const paddingTop = resolvePaddingNumber(flat.paddingTop, flat.paddingVertical, flat.padding, defaultTop);
    const paddingBottom = resolvePaddingNumber(flat.paddingBottom, flat.paddingVertical, flat.padding, 0);
    const paddingLeft = resolvePaddingNumber(
      flat.paddingLeft ?? flat.paddingStart,
      flat.paddingHorizontal,
      flat.padding,
      0,
    );
    const paddingRight = resolvePaddingNumber(
      flat.paddingRight ?? flat.paddingEnd,
      flat.paddingHorizontal,
      flat.padding,
      0,
    );

    const explicitPadding: TextStyle = {
      backgroundColor: "transparent",
      paddingTop,
      paddingBottom,
      paddingLeft,
      paddingRight,
      ...(Platform.OS === "android"
        ? { textAlignVertical: flat.textAlignVertical ?? "top" }
        : {}),
    };

    const mirror: TextStyle = {
      width: "100%",
      paddingTop,
      paddingBottom,
      paddingLeft,
      paddingRight,
      color: INVISIBLE_NATIVE_TEXT_COLOR,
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

    const mode = resolveNativeThemeMode(style, rest.placeholderTextColor);
    return {
      wrapperStyle: isFullscreen ? FULLSCREEN_WRAPPER_STYLE : COMPACT_WRAPPER_STYLE,
      adjustedInputStyle: [style, explicitPadding],
      mirrorTextStyle: mirror,
      pillFill: NATIVE_PILL_PALETTE[mode].fill,
    };
  }, [multiline, rest.placeholderTextColor, style]);

  const segments = useMemo(
    () =>
      liveText.length > 0 && pillLookup.size > 0
        ? segmentTextWithPills(liveText, pillLookup, { activeMention })
        : [],
    [activeMention, liveText, pillLookup],
  );
  const hasPills = useMemo(() => segments.some((seg) => seg.kind === "pill"), [segments]);

  const pillSpanStyle = useMemo<TextStyle>(
    () => ({
      color: INVISIBLE_NATIVE_TEXT_COLOR,
      backgroundColor: pillFill,
    }),
    [pillFill],
  );

  const mirrorScrollStyle = useMemo<TextStyle | null>(
    () => (scrollOffsetY !== 0 ? { transform: [{ translateY: -scrollOffsetY }] } : null),
    [scrollOffsetY],
  );

  // Render OrigType via origJsx so attachlyJsx never re-intercepts the wrapped input.
  const nativeInputElement = origJsx(OrigType, {
    ...rest,
    ref: innerRef,
    style: adjustedInputStyle,
    onChangeText: handleChangeText,
    onSelectionChange,
    onScroll: handleScroll,
  }) as ReactNode;

  return (
    <View style={wrapperStyle}>
      {hasPills ? (
        <View
          pointerEvents="none"
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          style={MIRROR_CLIP_STYLE}
        >
          <Text
            accessible={false}
            allowFontScaling={allowFontScaling}
            textBreakStrategy="simple"
            android_hyphenationFrequency="none"
            lineBreakStrategyIOS="none"
            style={[mirrorTextStyle, mirrorScrollStyle]}
          >
            {segments.map((seg) =>
              seg.kind === "text"
                ? seg.text
                : createElement(Text, { key: `pill-${seg.start}`, style: pillSpanStyle }, seg.rawToken),
            )}
          </Text>
        </View>
      ) : null}
      {nativeInputElement}
    </View>
  );
});
