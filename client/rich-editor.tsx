import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import type { StyleProp, TextStyle } from "react-native";
import {
  computePillArrowTarget,
  computePillBackspaceDeletion,
  computePillForwardDelete,
  findPillRanges,
  segmentTextWithPills,
  type MentionRange,
  type PillDescriptor,
  type TextSegment,
} from "../shared/mentions";

export interface EditingTextInputHandleLike {
  focus: () => void;
  blur: () => void;
  isFocused: () => boolean;
  getText: () => string;
  replaceText: (nextText: string, selection?: { start: number; end: number }) => void;
  setSelection: (selection: { start: number; end: number }) => void;
  reset: () => void;
  getNativeRef: () => unknown;
}

export interface RichComposerInputProps {
  initialValue?: string;
  placeholder?: string;
  placeholderTextColor?: string;
  accessibilityLabel?: string;
  editable?: boolean;
  autoFocus?: boolean;
  style?: StyleProp<TextStyle>;
  onChangeText?: (nextText: string) => void;
  onFocus?: () => void;
  onBlur?: () => void;
  onKeyPress?: (event: {
    nativeEvent: {
      key: string;
      shiftKey: boolean;
      metaKey: boolean;
      ctrlKey: boolean;
      altKey: boolean;
      isComposing: boolean;
    };
    preventDefault: () => void;
  }) => void;
  onSelectionChange?: (event: {
    nativeEvent: {
      selection: { start: number; end: number };
      text: string;
    };
  }) => void;
  pillLookup: ReadonlyMap<string, PillDescriptor>;
  activeMention: MentionRange | null;
  lastInsertedPillEndRef: { current: number | null };
}

interface UndoEntry {
  text: string;
  selection: { start: number; end: number };
}

const MAX_UNDO_STACK = 100;

function isPillElement(node: Node): node is HTMLSpanElement {
  return (
    node.nodeType === Node.ELEMENT_NODE &&
    (node as HTMLElement).dataset?.attachlyPill === "true"
  );
}

function isSentinelBr(node: Node): boolean {
  return (
    node.nodeType === Node.ELEMENT_NODE &&
    (node as HTMLElement).tagName === "BR" &&
    (node as HTMLElement).dataset?.attachlySentinel === "true"
  );
}

function serializeNode(node: Node, out: string[]): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const clean = (node.nodeValue ?? "").replace(/\u200B/g, "");
    if (clean) out.push(clean);
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;

  const el = node as HTMLElement;
  if (el.dataset?.attachlyPill === "true") {
    out.push(el.dataset.raw ?? el.textContent ?? "");
    return;
  }
  if (el.tagName === "BR") {
    if (el.dataset?.attachlySentinel !== "true") {
      out.push("\n");
    }
    return;
  }

  const isBlock = el.tagName === "DIV" || el.tagName === "P";
  if (isBlock && out.length > 0) {
    const prev = out[out.length - 1] ?? "";
    if (!prev.endsWith("\n")) {
      out.push("\n");
    }
  }
  for (let i = 0; i < el.childNodes.length; i += 1) {
    serializeNode(el.childNodes[i]!, out);
  }
}

function serializeEditorDom(root: HTMLElement): string {
  const out: string[] = [];
  for (let i = 0; i < root.childNodes.length; i += 1) {
    serializeNode(root.childNodes[i]!, out);
  }
  return out.join("");
}

function serializedLengthOf(node: Node): number {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.nodeValue ?? "").replace(/\u200B/g, "").length;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return 0;
  const el = node as HTMLElement;
  if (el.dataset?.attachlyPill === "true") {
    return (el.dataset.raw ?? el.textContent ?? "").length;
  }
  if (el.tagName === "BR") {
    return el.dataset?.attachlySentinel === "true" ? 0 : 1;
  }
  const out: string[] = [];
  serializeNode(el, out);
  return out.join("").length;
}

function domPointToOffset(root: HTMLElement, targetNode: Node, targetOffset: number): number {
  let acc = 0;
  let found = false;

  const visit = (node: Node): void => {
    if (found) return;
    if (node === targetNode) {
      if (node.nodeType === Node.TEXT_NODE) {
        acc += (node.nodeValue ?? "").slice(0, targetOffset).replace(/\u200B/g, "").length;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as HTMLElement;
        if (el.dataset?.attachlyPill === "true") {
          acc += targetOffset > 0 ? serializedLengthOf(el) : 0;
        } else {
          const limit = Math.min(targetOffset, el.childNodes.length);
          for (let i = 0; i < limit; i += 1) {
            const child = el.childNodes[i]!;
            if (
              child.nodeType === Node.ELEMENT_NODE &&
              ((child as HTMLElement).tagName === "DIV" || (child as HTMLElement).tagName === "P") &&
              acc > 0
            ) {
              acc += 1;
            }
            acc += serializedLengthOf(child);
          }
        }
      }
      found = true;
      return;
    }

    if (node.nodeType === Node.TEXT_NODE) {
      acc += (node.nodeValue ?? "").replace(/\u200B/g, "").length;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;

    const el = node as HTMLElement;
    if (el.dataset?.attachlyPill === "true") {
      if (el.contains(targetNode)) {
        acc += targetOffset > 0 ? serializedLengthOf(el) : 0;
        found = true;
        return;
      }
      acc += serializedLengthOf(el);
      return;
    }
    if (el.tagName === "BR") {
      acc += el.dataset?.attachlySentinel === "true" ? 0 : 1;
      return;
    }

    const isBlock = (el.tagName === "DIV" || el.tagName === "P") && el !== root;
    if (isBlock && acc > 0) {
      acc += 1;
    }
    for (let i = 0; i < el.childNodes.length; i += 1) {
      visit(el.childNodes[i]!);
      if (found) return;
    }
  };

  visit(root);
  return acc;
}

function getDomSelectionOffsets(root: HTMLElement): { start: number; end: number } | null {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !sel.focusNode) return null;
  if (!root.contains(sel.anchorNode) || !root.contains(sel.focusNode)) return null;
  const a = domPointToOffset(root, sel.anchorNode, sel.anchorOffset);
  const b = domPointToOffset(root, sel.focusNode, sel.focusOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

function offsetToDomPoint(root: HTMLElement, target: number): { node: Node; offset: number } {
  let pos = 0;
  const children = root.childNodes;
  const limit =
    children.length > 0 && isSentinelBr(children[children.length - 1]!)
      ? children.length - 1
      : children.length;

  for (let i = 0; i < limit; i += 1) {
    const child = children[i]!;
    if (child.nodeType === Node.TEXT_NODE) {
      const len = (child.nodeValue ?? "").length;
      if (target <= pos + len) {
        return { node: child, offset: Math.max(0, target - pos) };
      }
      pos += len;
      continue;
    }
    if (isPillElement(child)) {
      const len = (child.dataset.raw ?? child.textContent ?? "").length;
      if (target <= pos) {
        const prev = i > 0 ? children[i - 1] : null;
        if (prev && prev.nodeType === Node.TEXT_NODE) {
          return { node: prev, offset: (prev.nodeValue ?? "").length };
        }
        return { node: root, offset: i };
      }
      if (target <= pos + len) {
        const next = i + 1 < limit ? children[i + 1] : null;
        if (next && next.nodeType === Node.TEXT_NODE) {
          return { node: next, offset: 0 };
        }
        return { node: root, offset: i + 1 };
      }
      pos += len;
      continue;
    }
    const len = serializedLengthOf(child);
    if (target <= pos + len) {
      return { node: root, offset: target <= pos ? i : i + 1 };
    }
    pos += len;
  }

  if (limit > 0) {
    const last = children[limit - 1]!;
    if (last.nodeType === Node.TEXT_NODE) {
      return { node: last, offset: (last.nodeValue ?? "").length };
    }
  }
  return { node: root, offset: limit };
}

function setDomSelectionOffsets(root: HTMLElement, start: number, end: number): void {
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  if (!sel) return;
  const startPoint = offsetToDomPoint(root, Math.max(0, start));
  const endPoint = offsetToDomPoint(root, Math.max(0, end));
  const range = document.createRange();
  try {
    range.setStart(startPoint.node, startPoint.offset);
    range.setEnd(endPoint.node, endPoint.offset);
    sel.removeAllRanges();
    sel.addRange(range);
  } catch {
    // Ignore detached-node range errors during rapid unmounts.
  }
}

function domMatchesSegments(
  root: HTMLElement,
  segments: readonly TextSegment[],
  needsSentinel: boolean,
): boolean {
  const expectedCount = segments.length + (needsSentinel ? 1 : 0);
  if (root.childNodes.length !== expectedCount) return false;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const child = root.childNodes[i]!;
    if (seg.kind === "text") {
      if (child.nodeType !== Node.TEXT_NODE || child.nodeValue !== seg.text) {
        return false;
      }
    } else {
      if (!isPillElement(child)) return false;
      if (
        child.dataset.raw !== seg.rawToken ||
        child.dataset.tone !== seg.tone ||
        child.textContent !== seg.displayLabel ||
        (child.title || undefined) !== (seg.tooltip || undefined)
      ) {
        return false;
      }
    }
  }
  if (needsSentinel) {
    const last = root.childNodes[segments.length];
    if (!last || !isSentinelBr(last)) return false;
  }
  return true;
}

function createPillSpan(seg: Extract<TextSegment, { kind: "pill" }>): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = `attachly-pill attachly-pill--${seg.tone}`;
  span.setAttribute("contenteditable", "false");
  span.dataset.attachlyPill = "true";
  span.dataset.raw = seg.rawToken;
  span.dataset.tone = seg.tone;
  if (seg.tooltip) {
    span.title = seg.tooltip;
  }
  span.textContent = seg.displayLabel;
  return span;
}

function buildEditorCssStyle(placeholderTextColor: string | undefined): CSSProperties {
  // Paseo's withUnistyles applies typography, color, height, and padding via `.hash > *` onto this element.
  const css: Record<string, unknown> = {
    caretColor: "currentColor",
    overflowY: "auto",
  };
  if (placeholderTextColor) {
    css["--attachly-placeholder"] = placeholderTextColor;
  }
  return css as CSSProperties;
}

function syncOverflowMinHeight(el: HTMLDivElement): void {
  if (typeof window === "undefined") return;
  const maxInlineHeight = Math.max(220, Math.floor(window.innerHeight * 0.42));
  el.style.minHeight = "";
  const clientH = el.clientHeight;
  const scrollH = el.scrollHeight;
  // Expand only when pill padding wraps a line beyond Paseo's plain-text height mirror.
  if (clientH > 0 && clientH < maxInlineHeight && scrollH > clientH + 2) {
    el.style.minHeight = `${Math.min(scrollH, maxInlineHeight)}px`;
  }
}

export const AttachlyRichComposerInput = forwardRef<
  EditingTextInputHandleLike,
  RichComposerInputProps
>(function AttachlyRichComposerInput(props, ref) {
  const {
    initialValue = "",
    placeholder = "",
    placeholderTextColor,
    accessibilityLabel,
    editable = true,
    autoFocus = false,
    onChangeText,
    onFocus,
    onBlur,
    onKeyPress,
    onSelectionChange,
    pillLookup,
    activeMention,
    lastInsertedPillEndRef,
  } = props;

  const elRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<string>(initialValue);
  const selectionRef = useRef<{ start: number; end: number }>({
    start: initialValue.length,
    end: initialValue.length,
  });
  // Tracks what Paseo's cursor store last received so internal DOM syncs never suppress onSelectionChange.
  const lastEmittedSelectionRef = useRef<{ start: number; end: number }>({
    start: -1,
    end: -1,
  });
  const isComposingRef = useRef(false);
  const undoStackRef = useRef<UndoEntry[]>([]);
  const redoStackRef = useRef<UndoEntry[]>([]);

  const onChangeTextRef = useRef(onChangeText);
  onChangeTextRef.current = onChangeText;
  const onKeyPressRef = useRef(onKeyPress);
  onKeyPressRef.current = onKeyPress;
  const onSelectionChangeRef = useRef(onSelectionChange);
  onSelectionChangeRef.current = onSelectionChange;
  const pillLookupRef = useRef(pillLookup);
  pillLookupRef.current = pillLookup;
  const activeMentionRef = useRef(activeMention);
  activeMentionRef.current = activeMention;

  const emitSelection = useCallback(
    (sel: { start: number; end: number }, text: string, force = false) => {
      const clampedStart = Math.max(0, Math.min(sel.start, text.length));
      const clampedEnd = Math.max(clampedStart, Math.min(sel.end, text.length));
      selectionRef.current = { start: clampedStart, end: clampedEnd };
      const prevEmitted = lastEmittedSelectionRef.current;
      if (!force && prevEmitted.start === clampedStart && prevEmitted.end === clampedEnd) return;
      lastEmittedSelectionRef.current = { start: clampedStart, end: clampedEnd };
      onSelectionChangeRef.current?.({
        nativeEvent: {
          selection: { start: clampedStart, end: clampedEnd },
          text,
        },
      });
    },
    [],
  );

  const syncEmptyAttr = useCallback((el: HTMLDivElement, text: string) => {
    el.dataset.empty = text.length === 0 ? "true" : "false";
  }, []);

  const reconcileDom = useCallback(
    (
      nextText: string,
      options?: {
        selection?: { start: number; end: number } | null;
        ignoreActiveMention?: boolean;
        forceSelection?: boolean;
      },
    ) => {
      const el = elRef.current;
      if (!el) return;
      syncEmptyAttr(el, nextText);

      const segments = segmentTextWithPills(nextText, pillLookupRef.current, {
        activeMention: options?.ignoreActiveMention ? null : activeMentionRef.current,
      });
      const needsSentinel = nextText.endsWith("\n");

      const alreadyMatches = domMatchesSegments(el, segments, needsSentinel);
      const isFocused = typeof document !== "undefined" && document.activeElement === el;

      if (!alreadyMatches) {
        const frag = document.createDocumentFragment();
        for (const seg of segments) {
          if (seg.kind === "text") {
            frag.appendChild(document.createTextNode(seg.text));
          } else {
            frag.appendChild(createPillSpan(seg));
          }
        }
        if (needsSentinel) {
          const br = document.createElement("br");
          br.dataset.attachlySentinel = "true";
          frag.appendChild(br);
        }
        el.replaceChildren(frag);
      }

      if (options?.selection && (!alreadyMatches || options.forceSelection) && (isFocused || options.forceSelection)) {
        const start = Math.max(0, Math.min(options.selection.start, nextText.length));
        const end = Math.max(start, Math.min(options.selection.end, nextText.length));
        setDomSelectionOffsets(el, start, end);
      } else if (!alreadyMatches && isFocused) {
        const start = Math.max(0, Math.min(selectionRef.current.start, nextText.length));
        const end = Math.max(start, Math.min(selectionRef.current.end, nextText.length));
        setDomSelectionOffsets(el, start, end);
      }
      syncOverflowMinHeight(el);
    },
    [syncEmptyAttr],
  );

  const pushUndoSnapshot = useCallback((text: string, selection: { start: number; end: number }) => {
    const stack = undoStackRef.current;
    const top = stack[stack.length - 1];
    if (top && top.text === text) return;
    stack.push({ text, selection: { ...selection } });
    if (stack.length > MAX_UNDO_STACK) {
      stack.shift();
    }
    redoStackRef.current.length = 0;
  }, []);

  const commitLocalEdit = useCallback(
    (
      nextText: string,
      nextSelection: { start: number; end: number },
      options?: { recordUndo?: boolean; ignoreActiveMention?: boolean },
    ) => {
      if (options?.recordUndo !== false) {
        pushUndoSnapshot(textRef.current, selectionRef.current);
      }
      textRef.current = nextText;
      lastInsertedPillEndRef.current = null;
      reconcileDom(nextText, {
        selection: nextSelection,
        ignoreActiveMention: options?.ignoreActiveMention,
        forceSelection: true,
      });
      onChangeTextRef.current?.(nextText);
      emitSelection(nextSelection, nextText, true);
    },
    [emitSelection, lastInsertedPillEndRef, pushUndoSnapshot, reconcileDom],
  );

  // Attach textarea-compatible getters on the div so Paseo's snapshot/paste hooks read canonical text & offsets.
  useLayoutEffect(() => {
    const el = elRef.current;
    if (!el) return;

    Object.defineProperties(el, {
      value: {
        configurable: true,
        get: () => textRef.current,
        set: (next: string) => {
          const val = typeof next === "string" ? next : "";
          textRef.current = val;
          reconcileDom(val, { ignoreActiveMention: true });
        },
      },
      selectionStart: {
        configurable: true,
        get: () => {
          const live = getDomSelectionOffsets(el);
          return live ? live.start : selectionRef.current.start;
        },
        set: (next: number) => {
          const pos = Number.isFinite(next) ? Math.max(0, Math.min(next, textRef.current.length)) : 0;
          const end = Math.max(pos, selectionRef.current.end);
          selectionRef.current = { start: pos, end };
          if (document.activeElement === el) {
            setDomSelectionOffsets(el, pos, end);
          }
        },
      },
      selectionEnd: {
        configurable: true,
        get: () => {
          const live = getDomSelectionOffsets(el);
          return live ? live.end : selectionRef.current.end;
        },
        set: (next: number) => {
          const pos = Number.isFinite(next) ? Math.max(0, Math.min(next, textRef.current.length)) : 0;
          const start = Math.min(selectionRef.current.start, pos);
          selectionRef.current = { start, end: pos };
          if (document.activeElement === el) {
            setDomSelectionOffsets(el, start, pos);
          }
        },
      },
      setSelectionRange: {
        configurable: true,
        value: (start: number, end: number) => {
          const clampedStart = Math.max(0, Math.min(start, textRef.current.length));
          const clampedEnd = Math.max(clampedStart, Math.min(end, textRef.current.length));
          selectionRef.current = { start: clampedStart, end: clampedEnd };
          if (document.activeElement === el) {
            setDomSelectionOffsets(el, clampedStart, clampedEnd);
          }
        },
      },
    });

    reconcileDom(textRef.current, { ignoreActiveMention: true });

    if (autoFocus) {
      el.focus();
      setDomSelectionOffsets(el, textRef.current.length, textRef.current.length);
    }
  }, [autoFocus, reconcileDom]);

  // Re-sync pills whenever attachments or active @ mention changes.
  useLayoutEffect(() => {
    if (isComposingRef.current) return;
    reconcileDom(textRef.current);
  }, [activeMention, pillLookup, reconcileDom]);

  // Track IME composition and live selection changes.
  useEffect(() => {
    const el = elRef.current;
    if (!el || typeof document === "undefined") return;

    const handleCompositionStart = () => {
      isComposingRef.current = true;
    };
    const handleCompositionEnd = () => {
      isComposingRef.current = false;
      const nextText = serializeEditorDom(el);
      const liveSel = getDomSelectionOffsets(el) ?? {
        start: nextText.length,
        end: nextText.length,
      };
      if (nextText !== textRef.current) {
        textRef.current = nextText;
        reconcileDom(nextText, { selection: liveSel });
        onChangeTextRef.current?.(nextText);
      }
      emitSelection(liveSel, nextText);
    };
    const handleSelectionChange = () => {
      if (document.activeElement !== el || isComposingRef.current) return;
      const liveSel = getDomSelectionOffsets(el);
      if (!liveSel) return;
      emitSelection(liveSel, serializeEditorDom(el));
    };

    el.addEventListener("compositionstart", handleCompositionStart);
    el.addEventListener("compositionend", handleCompositionEnd);
    document.addEventListener("selectionchange", handleSelectionChange);
    return () => {
      el.removeEventListener("compositionstart", handleCompositionStart);
      el.removeEventListener("compositionend", handleCompositionEnd);
      document.removeEventListener("selectionchange", handleSelectionChange);
    };
  }, [emitSelection, reconcileDom]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        const el = elRef.current;
        if (!el) return;
        el.focus();
      },
      blur: () => {
        elRef.current?.blur();
      },
      isFocused: () => typeof document !== "undefined" && document.activeElement === elRef.current,
      getText: () => {
        const el = elRef.current;
        if (!el) return textRef.current;
        const live = serializeEditorDom(el);
        textRef.current = live;
        return live;
      },
      replaceText: (nextText: string, selection?: { start: number; end: number }) => {
        if (nextText !== textRef.current) {
          pushUndoSnapshot(textRef.current, selectionRef.current);
        }
        textRef.current = nextText;
        const targetSel = selection
          ? {
              start: Math.max(0, Math.min(selection.start, nextText.length)),
              end: Math.max(
                Math.max(0, Math.min(selection.start, nextText.length)),
                Math.min(selection.end, nextText.length),
              ),
            }
          : { start: nextText.length, end: nextText.length };
        selectionRef.current = targetSel;
        lastEmittedSelectionRef.current = targetSel;
        reconcileDom(nextText, {
          selection: targetSel,
          ignoreActiveMention: true,
          forceSelection: Boolean(selection),
        });
      },
      setSelection: (selection: { start: number; end: number }) => {
        const el = elRef.current;
        const len = textRef.current.length;
        const start = Math.max(0, Math.min(selection.start, len));
        const end = Math.max(start, Math.min(selection.end, len));
        selectionRef.current = { start, end };
        lastEmittedSelectionRef.current = { start, end };
        if (el && document.activeElement === el) {
          setDomSelectionOffsets(el, start, end);
        }
      },
      reset: () => {
        textRef.current = "";
        selectionRef.current = { start: 0, end: 0 };
        lastEmittedSelectionRef.current = { start: 0, end: 0 };
        lastInsertedPillEndRef.current = null;
        undoStackRef.current.length = 0;
        redoStackRef.current.length = 0;
        reconcileDom("", { selection: { start: 0, end: 0 }, ignoreActiveMention: true });
      },
      getNativeRef: () => elRef.current,
    }),
    [lastInsertedPillEndRef, pushUndoSnapshot, reconcileDom],
  );

  const handleInput = useCallback(() => {
    const el = elRef.current;
    if (!el || isComposingRef.current) return;
    const prevText = textRef.current;
    const prevSel = selectionRef.current;
    const nextText = serializeEditorDom(el);
    const liveSel = getDomSelectionOffsets(el) ?? {
      start: nextText.length,
      end: nextText.length,
    };

    if (nextText !== prevText) {
      pushUndoSnapshot(prevText, prevSel);
      textRef.current = nextText;
      lastInsertedPillEndRef.current = null;
      reconcileDom(nextText, { selection: liveSel });
      onChangeTextRef.current?.(nextText);
    } else {
      syncEmptyAttr(el, nextText);
    }
    emitSelection(liveSel, nextText);
  }, [emitSelection, lastInsertedPillEndRef, pushUndoSnapshot, reconcileDom, syncEmptyAttr]);

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      const el = elRef.current;
      if (!el || !editable) return;
      const nativeEvent = event.nativeEvent;
      const isComposing = isComposingRef.current || Boolean(nativeEvent.isComposing);
      if (isComposing) return;

      const hasMod = event.metaKey || event.ctrlKey;

      // Custom Undo / Redo so whole-pill deletions and insertions undo atomically.
      if (hasMod && !event.altKey && event.key.toLowerCase() === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          const redo = redoStackRef.current.pop();
          if (redo) {
            undoStackRef.current.push({
              text: textRef.current,
              selection: { ...selectionRef.current },
            });
            commitLocalEdit(redo.text, redo.selection, {
              recordUndo: false,
              ignoreActiveMention: true,
            });
          }
        } else {
          const undo = undoStackRef.current.pop();
          if (undo) {
            redoStackRef.current.push({
              text: textRef.current,
              selection: { ...selectionRef.current },
            });
            commitLocalEdit(undo.text, undo.selection, {
              recordUndo: false,
              ignoreActiveMention: true,
            });
          }
        }
        return;
      }

      if (hasMod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "y") {
        event.preventDefault();
        const redo = redoStackRef.current.pop();
        if (redo) {
          undoStackRef.current.push({
            text: textRef.current,
            selection: { ...selectionRef.current },
          });
          commitLocalEdit(redo.text, redo.selection, {
            recordUndo: false,
            ignoreActiveMention: true,
          });
        }
        return;
      }

      const liveSel = getDomSelectionOffsets(el) ?? selectionRef.current;
      selectionRef.current = liveSel;

      // Forward to Paseo's MessageInput / AttachlyAutocompleteBinding first (Enter submit, autocomplete, recall).
      let preventedByHost = false;
      onKeyPressRef.current?.({
        nativeEvent: {
          key: event.key,
          shiftKey: event.shiftKey,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          isComposing: false,
        },
        preventDefault: () => {
          preventedByHost = true;
          event.preventDefault();
        },
      });
      if (preventedByHost || event.defaultPrevented) {
        return;
      }

      const currentText = textRef.current;
      const pills = findPillRanges(currentText, pillLookupRef.current, {
        activeMention: activeMentionRef.current,
      });

      // Whole-pill Backspace deletion (immediately after pill, inside pill, or after trailing space).
      if (event.key === "Backspace" && !hasMod && !event.shiftKey) {
        if (liveSel.start === liveSel.end) {
          const deleted = computePillBackspaceDeletion({
            text: currentText,
            cursor: liveSel.start,
            pills,
            justInsertedEnd: lastInsertedPillEndRef.current,
          });
          if (deleted) {
            event.preventDefault();
            commitLocalEdit(deleted.text, { start: deleted.cursor, end: deleted.cursor });
            return;
          }
        } else {
          // Range deletion containing pills: keep DOM flat cleanly.
          event.preventDefault();
          const nextText = currentText.slice(0, liveSel.start) + currentText.slice(liveSel.end);
          commitLocalEdit(nextText, { start: liveSel.start, end: liveSel.start });
          return;
        }
      }

      // Whole-pill Forward Delete.
      if (event.key === "Delete" && !hasMod && !event.shiftKey && liveSel.start === liveSel.end) {
        const deleted = computePillForwardDelete({
          text: currentText,
          cursor: liveSel.start,
          pills,
        });
        if (deleted) {
          event.preventDefault();
          commitLocalEdit(deleted.text, { start: deleted.cursor, end: deleted.cursor });
          return;
        }
      }

      // Atomic ArrowLeft / ArrowRight skipping cleanly over non-editable pill spans in Chromium.
      if (
        (event.key === "ArrowLeft" || event.key === "ArrowRight") &&
        !hasMod &&
        !event.altKey &&
        !event.shiftKey &&
        liveSel.start === liveSel.end
      ) {
        const target = computePillArrowTarget({
          cursor: liveSel.start,
          direction: event.key === "ArrowLeft" ? "left" : "right",
          pills,
        });
        if (target !== null) {
          event.preventDefault();
          setDomSelectionOffsets(el, target, target);
          emitSelection({ start: target, end: target }, currentText);
          return;
        }
      }

      // Shift+Enter (or Enter in mod-enter mode): insert clean `\n` without browser <div>/<p> wrappers.
      if (event.key === "Enter") {
        event.preventDefault();
        const nextText =
          currentText.slice(0, liveSel.start) + "\n" + currentText.slice(liveSel.end);
        const nextCursor = liveSel.start + 1;
        commitLocalEdit(nextText, { start: nextCursor, end: nextCursor });
      }
    },
    [commitLocalEdit, editable, emitSelection, lastInsertedPillEndRef],
  );

  const handleCopyOrCut = useCallback(
    (event: ReactClipboardEvent<HTMLDivElement>, isCut: boolean) => {
      const el = elRef.current;
      if (!el) return;
      const sel = getDomSelectionOffsets(el);
      if (!sel || sel.start === sel.end) return;
      const selectedCanonical = textRef.current.slice(sel.start, sel.end);
      event.clipboardData?.setData("text/plain", selectedCanonical);
      event.preventDefault();
      if (isCut && editable) {
        const nextText = textRef.current.slice(0, sel.start) + textRef.current.slice(sel.end);
        commitLocalEdit(nextText, { start: sel.start, end: sel.start });
      }
    },
    [commitLocalEdit, editable],
  );

  const handlePaste = useCallback(
    (event: ReactClipboardEvent<HTMLDivElement>) => {
      // Paseo's native paste listener on `el` runs first (images, files, linked HTML).
      if (event.defaultPrevented || !editable) return;
      const clipboard = event.clipboardData;
      if (!clipboard) return;
      // Leave raster image / file pastes untouched if native listener is handling them.
      if (clipboard.files && clipboard.files.length > 0) return;
      const plain = clipboard.getData("text/plain");
      if (typeof plain !== "string") return;
      event.preventDefault();
      const el = elRef.current;
      const sel = (el ? getDomSelectionOffsets(el) : null) ?? selectionRef.current;
      const normalized = plain.replace(/\r\n?/g, "\n");
      const current = textRef.current;
      const nextText = current.slice(0, sel.start) + normalized + current.slice(sel.end);
      const nextCursor = sel.start + normalized.length;
      commitLocalEdit(nextText, { start: nextCursor, end: nextCursor }, { ignoreActiveMention: true });
    },
    [commitLocalEdit, editable],
  );

  // Clicking a pill snaps caret immediately before or after it so Backspace deletes it cleanly.
  const handleMouseDown = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const el = elRef.current;
      if (!el || !editable) return;
      const target = event.target as HTMLElement | null;
      const pillEl = target?.closest?.('[data-attachly-pill="true"]') as HTMLSpanElement | null;
      if (!pillEl || !el.contains(pillEl)) return;
      event.preventDefault();
      el.focus();
      const rect = pillEl.getBoundingClientRect();
      const clickRightHalf = event.clientX >= rect.left + rect.width / 2;
      const pillStart = domPointToOffset(el, pillEl, 0);
      const rawLen = (pillEl.dataset.raw ?? pillEl.textContent ?? "").length;
      const targetOffset = clickRightHalf ? pillStart + rawLen : pillStart;
      setDomSelectionOffsets(el, targetOffset, targetOffset);
      emitSelection({ start: targetOffset, end: targetOffset }, textRef.current);
    },
    [editable, emitSelection],
  );

  const cssStyle = useMemo(
    () => buildEditorCssStyle(placeholderTextColor),
    [placeholderTextColor],
  );

  return (
    <div
      ref={elRef}
      role="textbox"
      aria-multiline="true"
      aria-label={accessibilityLabel}
      contentEditable={editable}
      suppressContentEditableWarning
      spellCheck
      data-composer-input=""
      data-editable={editable ? "true" : "false"}
      data-empty={textRef.current.length === 0 ? "true" : "false"}
      data-placeholder={placeholder}
      className="attachly-editor"
      style={cssStyle}
      onInput={handleInput}
      onKeyDown={handleKeyDown}
      onFocus={onFocus}
      onBlur={onBlur}
      onMouseDown={handleMouseDown}
      onCopy={(e) => handleCopyOrCut(e, false)}
      onCut={(e) => handleCopyOrCut(e, true)}
      onPaste={handlePaste}
    />
  );
});
