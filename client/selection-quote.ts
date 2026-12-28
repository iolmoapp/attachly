import { Platform } from "react-native";
import {
  extractComposerFromFiber,
  type ReactFiberLike,
} from "../shared/composer-fiber";
import {
  appendMessageQuoteAttachment,
  buildMessageQuoteAttachment,
  computeQuotePopoverTop,
  nextMessageQuoteNumber,
  type MessageQuoteSource,
} from "../shared/mentions";
import {
  getQuoteButtonPosition,
  registerQuotedMessage,
  subscribeFolderRegistry,
} from "./folder-registry";

interface ComposerTarget {
  inputElement: HTMLElement;
  addQuoteSelection: (input: { text: string; source: MessageQuoteSource }) => void;
}

interface SelectionAnchorRect {
  firstLeft: number;
  firstRight: number;
  lastLeft: number;
  lastRight: number;
  top: number;
  bottom: number;
}

interface ActiveQuoteSelection {
  text: string;
  source: MessageQuoteSource;
  container: HTMLElement;
  anchorRect: SelectionAnchorRect;
}

const POPOVER_ID = "attachly-selection-quote-popover";
const COMPOSER_INPUT_SELECTOR = "[data-composer-input], [data-prompt-editor]";

// Crisp Lucide-style MessageSquarePlus icon for the floating selection action.
const QUOTE_ACTION_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>' +
  '<path d="M12 7v6"/><path d="M9 10h6"/>' +
  "</svg>";

function getReactFiber(el: Element): ReactFiberLike | null {
  // Walk up ancestors so Paseo 0.23+'s TipTap [data-prompt-editor] resolves to <EditorContent>'s fiber.
  let cur: Element | null = el;
  for (let depth = 0; cur && depth < 6; depth += 1, cur = cur.parentElement) {
    const rec = cur as unknown as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) {
        const val = rec[key];
        if (val && typeof val === "object") return val as ReactFiberLike;
      }
    }
  }
  return null;
}

function closestElement(node: Node | null): HTMLElement | null {
  if (!node) return null;
  if (node.nodeType === Node.ELEMENT_NODE) return node as HTMLElement;
  return node.parentElement;
}

function isInsideIgnoredArea(el: HTMLElement | null): boolean {
  if (!el) return true;
  return Boolean(
    el.closest(
      `${COMPOSER_INPUT_SELECTOR}, input, textarea, [contenteditable="true"], [role="menu"], [data-testid="user-message-trailing-row"], [data-testid="composer-attachment-tray"], .attachly-selection-popover`,
    ),
  );
}

function classifyMessageEndpoint(
  el: HTMLElement | null,
): { source: "assistant" | "user"; container: HTMLElement } | null {
  if (!el || isInsideIgnoredArea(el)) return null;
  const assistant = el.closest('[data-testid="assistant-message"]') as HTMLElement | null;
  if (assistant) {
    return { source: "assistant", container: assistant };
  }
  const userMsg = el.closest('[data-testid="user-message"]') as HTMLElement | null;
  if (userMsg) {
    // Require selection inside the user message text rather than attachment chips or buttons.
    const textEl = el.closest('[data-message-text="true"]') as HTMLElement | null;
    if (textEl && userMsg.contains(textEl)) {
      return { source: "user", container: userMsg };
    }
    if (!el.closest("button, [role='button']")) {
      const hasMessageText = Boolean(userMsg.querySelector('[data-message-text="true"]'));
      if (hasMessageText) {
        return { source: "user", container: userMsg };
      }
    }
    return null;
  }
  // Support plugin timeline renderers (e.g. Cleanly cards, Callout, List, Tables, Diagrams)
  // and tool outputs rendered inside the chat scroll outside `[data-testid="assistant-message"]`.
  const chatScroll = el.closest('[data-testid="agent-chat-scroll"]') as HTMLElement | null;
  if (chatScroll && !el.closest("button, [role='button'], [role='tab'], [role='menuitem']")) {
    return { source: "assistant", container: chatScroll };
  }
  return null;
}

function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden" || style.opacity === "0") {
    return false;
  }
  return true;
}

function isEditableComposerInput(el: HTMLElement): boolean {
  if (el.getAttribute("data-editable") === "false") return false;
  if (el.getAttribute("aria-readonly") === "true") return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    return !el.disabled && !el.readOnly;
  }
  return el.getAttribute("contenteditable") !== "false";
}

function collectComposerTargets(root: ParentNode): ComposerTarget[] {
  const nodes = root.querySelectorAll(COMPOSER_INPUT_SELECTOR);
  const targets: ComposerTarget[] = [];
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    if (!(el instanceof HTMLElement)) continue;
    if (!isElementVisible(el) || !isEditableComposerInput(el)) continue;
    const composer = extractComposerFromFiber(getReactFiber(el));
    if (!composer) continue;
    targets.push({
      inputElement: el,
      addQuoteSelection: ({ text, source }) => {
        composer.onChangeAttachments((prev) => {
          const list = Array.isArray(prev) ? prev : [];
          const attachment = buildMessageQuoteAttachment({
            text,
            source,
            quoteNumber: nextMessageQuoteNumber(list),
          });
          if (!attachment) return list;
          const next = appendMessageQuoteAttachment(list, attachment);
          if (next !== list) {
            registerQuotedMessage({
              title: attachment.attachment.title,
              source,
              preview: text,
            });
          }
          return next;
        });
      },
    });
  }
  return targets;
}

function chooseNearestTarget(
  candidates: readonly ComposerTarget[],
  nodeEl: HTMLElement,
): ComposerTarget | null {
  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0]!;

  const active = document.activeElement;
  const focused = candidates.find(
    (entry) => entry.inputElement === active || entry.inputElement.contains(active),
  );
  if (focused) return focused;

  const source = nodeEl.getBoundingClientRect();
  const sourceX = (source.left + source.right) / 2;
  const sourceY = (source.top + source.bottom) / 2;
  let nearest: ComposerTarget | null = null;
  let nearestDistance = Infinity;
  for (const entry of candidates) {
    const rect = entry.inputElement.getBoundingClientRect();
    const dx = Math.max(rect.left - sourceX, 0, sourceX - rect.right);
    const dy = Math.max(rect.top - sourceY, 0, sourceY - rect.bottom);
    const distance = dx * dx + dy * dy;
    if (distance < nearestDistance) {
      nearest = entry;
      nearestDistance = distance;
    }
  }
  return nearest;
}

/**
 * Resolves the visible interactive composer for the chat pane containing `nodeEl` directly
 * from the DOM and React fiber tree, so quoting works even before any JSX bridge mounts.
 */
function findComposerTargetForNode(nodeEl: HTMLElement): ComposerTarget | null {
  const anchor =
    (nodeEl.closest('[data-testid="agent-chat-scroll"]') as HTMLElement | null) ?? nodeEl;
  let ancestor: HTMLElement | null = anchor.parentElement;
  while (ancestor && ancestor !== document.body && ancestor !== document.documentElement) {
    const matches = collectComposerTargets(ancestor);
    if (matches.length > 0) return chooseNearestTarget(matches, nodeEl);
    ancestor = ancestor.parentElement;
  }
  return chooseNearestTarget(collectComposerTargets(document), nodeEl);
}

function focusComposerInput(el: HTMLElement): void {
  if (!el.isConnected) return;
  el.focus();
  const inputLike = el as unknown as {
    value?: unknown;
    setSelectionRange?: (start: number, end: number) => void;
  };
  if (typeof inputLike.setSelectionRange === "function") {
    const len = typeof inputLike.value === "string" ? inputLike.value.length : 0;
    try {
      inputLike.setSelectionRange(len, len);
    } catch {
      // Ignore selection range errors on detached or non-selectable inputs.
    }
  }
}

function getExternalSelectionPopoverRect(): DOMRect | null {
  // Avoid overlapping Paseo's annotations plugin selection toolbar when both plugins are active.
  const host = document.querySelector("[data-paseo-annotations-popover]");
  const panel = host?.shadowRoot?.querySelector(".panel") as HTMLElement | null;
  if (!panel) return null;
  const rect = panel.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  return rect;
}

function measureRangeRect(range: Range): SelectionAnchorRect | null {
  const rawRects = Array.from(range.getClientRects()).filter(
    (rect) => rect.width > 0.5 && rect.height > 0.5,
  );
  const rects = rawRects.length > 0 ? rawRects : [range.getBoundingClientRect()];
  const valid = rects.filter((rect) => rect.width > 0.5 || rect.height > 0.5);
  if (valid.length === 0) return null;

  let top = Infinity;
  let bottom = -Infinity;

  const first = valid[0]!;
  const last = valid[valid.length - 1]!;
  for (const r of valid) {
    if (r.top < top) top = r.top;
    if (r.bottom > bottom) bottom = r.bottom;
  }

  if (bottom < 0 || top > window.innerHeight) return null;
  return {
    firstLeft: first.left,
    firstRight: first.right,
    lastLeft: last.left,
    lastRight: last.right,
    top,
    bottom,
  };
}

function readActiveQuoteSelection(): ActiveQuoteSelection | null {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;

  const text = sel.toString().trim();
  if (text.length === 0) return null;

  const range = sel.getRangeAt(0);
  const startEl = closestElement(range.startContainer);
  const endEl = closestElement(range.endContainer);
  if (isInsideIgnoredArea(startEl) || isInsideIgnoredArea(endEl)) return null;

  const startHit = classifyMessageEndpoint(startEl);
  const endHit = classifyMessageEndpoint(endEl);

  let source: MessageQuoteSource | null = null;
  let container: HTMLElement | null = null;

  if (startHit && endHit) {
    source = startHit.source === endHit.source ? startHit.source : "message";
    container = startHit.container;
  } else if (startHit || endHit) {
    const hit = (startHit ?? endHit)!;
    const commonEl = closestElement(range.commonAncestorContainer);
    if (!commonEl?.closest('[data-testid="agent-chat-scroll"]')) return null;
    source = hit.source;
    container = hit.container;
  } else {
    // Handle range whose common ancestor is agent-chat-scroll wrapping full message nodes.
    const commonEl = closestElement(range.commonAncestorContainer);
    const chatScroll = commonEl?.closest('[data-testid="agent-chat-scroll"]') as HTMLElement | null;
    if (!chatScroll) return null;
    const messages = chatScroll.querySelectorAll(
      '[data-testid="assistant-message"], [data-testid="user-message"] [data-message-text="true"]',
    );
    let hasAssistant = false;
    let hasUser = false;
    let firstContainer: HTMLElement | null = null;
    for (let i = 0; i < messages.length; i += 1) {
      const msg = messages[i] as HTMLElement;
      try {
        if (!range.intersectsNode(msg)) continue;
      } catch {
        continue;
      }
      if (!firstContainer) firstContainer = msg;
      if (msg.getAttribute("data-testid") === "assistant-message") {
        hasAssistant = true;
      } else {
        hasUser = true;
      }
    }
    if (!firstContainer) {
      // Allow selection wholly inside a plugin timeline card (e.g. Cleanly) inside agent-chat-scroll.
      source = "assistant";
      container = chatScroll;
    } else {
      source = hasAssistant && hasUser ? "message" : hasAssistant ? "assistant" : "user";
      container = firstContainer;
    }
  }

  if (!source || !container) return null;
  if (!findComposerTargetForNode(container)) return null;
  const anchorRect = measureRangeRect(range);
  if (!anchorRect) return null;

  return { text, source, container, anchorRect };
}

export function installSelectionQuoteController(): () => void {
  if (Platform.OS !== "web" || typeof document === "undefined" || typeof window === "undefined") {
    return () => {};
  }

  let button: HTMLButtonElement | null = null;
  let activeSelection: ActiveQuoteSelection | null = null;
  let isPointerDown = false;
  let lastCommittedAt = 0;
  let rafId: number | null = null;
  let focusRafId: number | null = null;
  let debounceId: ReturnType<typeof setTimeout> | null = null;

  const cancelScheduled = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (debounceId !== null) {
      clearTimeout(debounceId);
      debounceId = null;
    }
  };

  const cancelFocusRaf = () => {
    if (focusRafId !== null) {
      window.cancelAnimationFrame(focusRafId);
      focusRafId = null;
    }
  };

  const hidePopover = () => {
    cancelScheduled();
    activeSelection = null;
    if (button) {
      button.style.display = "none";
      button.style.opacity = "0";
    }
  };

  const ensureButton = (): HTMLButtonElement => {
    if (button && button.isConnected) return button;
    const existing = document.getElementById(POPOVER_ID) as HTMLButtonElement | null;
    if (existing) existing.remove();

    const btn = document.createElement("button");
    btn.id = POPOVER_ID;
    btn.type = "button";
    btn.className = "attachly-selection-popover";
    btn.setAttribute("aria-label", "Add selected text to chat");
    btn.style.display = "none";
    btn.style.opacity = "0";
    btn.innerHTML = `${QUOTE_ACTION_SVG}<span>Add to chat</span>`;

    const commitQuote = () => {
      const now = Date.now();
      if (now - lastCommittedAt < 350) return;
      lastCommittedAt = now;
      const current = activeSelection ?? readActiveQuoteSelection();
      if (!current) {
        hidePopover();
        return;
      }
      const target = findComposerTargetForNode(current.container);
      if (!target) {
        hidePopover();
        return;
      }
      target.addQuoteSelection({
        text: current.text,
        source: current.source,
      });
      try {
        window.getSelection()?.removeAllRanges();
      } catch {
        // Ignore selection clear failures.
      }
      hidePopover();
      focusComposerInput(target.inputElement);
      // Re-focus after commit in case the native textarea upgraded to AttachlyRichComposerInput.
      cancelFocusRaf();
      focusRafId = window.requestAnimationFrame(() => {
        focusRafId = null;
        if (target.inputElement.isConnected) return;
        const refreshed = findComposerTargetForNode(current.container);
        if (refreshed) focusComposerInput(refreshed.inputElement);
      });
    };

    // Prevent clearing the user's text selection on pointer/touch press before action fires.
    btn.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    btn.addEventListener(
      "touchstart",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
      },
      { passive: false },
    );
    btn.addEventListener(
      "touchend",
      (event) => {
        event.preventDefault();
        event.stopPropagation();
        commitQuote();
      },
      { passive: false },
    );
    btn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      commitQuote();
    });

    document.body.appendChild(btn);
    button = btn;
    return btn;
  };

  const updatePopoverNow = () => {
    if (isPointerDown) return;
    const next = readActiveQuoteSelection();
    if (!next) {
      hidePopover();
      return;
    }

    activeSelection = next;
    const btn = ensureButton();
    btn.style.display = "inline-flex";
    btn.style.visibility = "hidden";
    btn.style.opacity = "0";

    const width = btn.offsetWidth || 124;
    const height = btn.offsetHeight || 32;
    const preferred = getQuoteButtonPosition();
    const centerX =
      preferred === "above"
        ? (next.anchorRect.firstLeft + next.anchorRect.firstRight) / 2
        : (next.anchorRect.lastLeft + next.anchorRect.lastRight) / 2;
    const left = Math.max(12, Math.min(window.innerWidth - width - 12, centerX - width / 2));

    const externalRect = getExternalSelectionPopoverRect();
    const top = computeQuotePopoverTop({
      anchorTop: next.anchorRect.top,
      anchorBottom: next.anchorRect.bottom,
      buttonHeight: height,
      viewportHeight: window.innerHeight,
      preferred,
      gap: 10,
      margin: 12,
      externalRect,
      buttonLeft: left,
      buttonWidth: width,
    });

    btn.style.left = `${Math.round(left)}px`;
    btn.style.top = `${Math.round(top)}px`;
    btn.style.visibility = "visible";
    btn.style.opacity = "1";
  };

  const scheduleUpdate = (delayMs = 0) => {
    cancelScheduled();
    if (delayMs > 0) {
      debounceId = setTimeout(() => {
        debounceId = null;
        updatePopoverNow();
      }, delayMs);
    } else {
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        updatePopoverNow();
      });
    }
  };

  const handlePointerDown = (event: Event) => {
    const target = event.target as Node | null;
    if (button && target && button.contains(target)) {
      return;
    }
    isPointerDown = true;
    hidePopover();
  };

  const handlePointerUp = (event: Event) => {
    const target = event.target as Node | null;
    if (button && target && button.contains(target)) {
      return;
    }
    isPointerDown = false;
    // Let Chromium finish updating Selection before measuring its range.
    scheduleUpdate(50);
  };

  const handlePointerCancel = () => {
    isPointerDown = false;
    scheduleUpdate(50);
  };

  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && activeSelection) {
      hidePopover();
    }
  };

  const handleKeyUp = (event: KeyboardEvent) => {
    if (
      event.shiftKey ||
      event.key === "Shift" ||
      event.key.startsWith("Arrow") ||
      (event.key.toLowerCase() === "a" && (event.metaKey || event.ctrlKey))
    ) {
      scheduleUpdate(0);
    }
  };

  const handleSelectionChange = () => {
    if (isPointerDown) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) {
      hidePopover();
      return;
    }
    scheduleUpdate(90);
  };

  const handleScrollOrResize = () => {
    if (!activeSelection) return;
    hidePopover();
  };

  document.addEventListener("pointerdown", handlePointerDown, true);
  document.addEventListener("pointerup", handlePointerUp, true);
  document.addEventListener("mouseup", handlePointerUp, true);
  document.addEventListener("touchend", handlePointerUp, true);
  document.addEventListener("pointercancel", handlePointerCancel, true);
  document.addEventListener("keydown", handleKeyDown, true);
  document.addEventListener("keyup", handleKeyUp, true);
  document.addEventListener("selectionchange", handleSelectionChange);
  document.addEventListener("scroll", handleScrollOrResize, true);
  window.addEventListener("resize", handleScrollOrResize);
  const stopRegistry = subscribeFolderRegistry(() => {
    if (activeSelection) scheduleUpdate(0);
  });

  return () => {
    cancelScheduled();
    cancelFocusRaf();
    stopRegistry();
    document.removeEventListener("pointerdown", handlePointerDown, true);
    document.removeEventListener("pointerup", handlePointerUp, true);
    document.removeEventListener("mouseup", handlePointerUp, true);
    document.removeEventListener("touchend", handlePointerUp, true);
    document.removeEventListener("pointercancel", handlePointerCancel, true);
    document.removeEventListener("keydown", handleKeyDown, true);
    document.removeEventListener("keyup", handleKeyUp, true);
    document.removeEventListener("selectionchange", handleSelectionChange);
    document.removeEventListener("scroll", handleScrollOrResize, true);
    window.removeEventListener("resize", handleScrollOrResize);
    button?.remove();
    button = null;
    activeSelection = null;
  };
}
