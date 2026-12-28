import { Platform } from "react-native";
import {
  extractComposerFromFiber,
  type ReactFiberLike,
  type ResolvedComposerProps,
} from "../shared/composer-fiber";
import {
  appendPaseoTabAttachment,
  appendPathReferenceAttachment,
  buildPaseoTabAttachment,
  buildPathReferenceAttachment,
  formatPaseoTabKindLabel,
  isMacAppBundlePath,
  parseSidebarlyDragKey,
  parseWorkspaceTabTestId,
  type ParsedDraggableTabTarget,
  type PathReferenceKind,
} from "../shared/mentions";
import {
  parseWorkspaceFileDragPayload,
  WORKSPACE_FILE_DRAG_MIME,
  type WorkspaceFileSelection,
} from "../shared/paths";
import {
  getDragTabToAttach,
  markTabAttachedToComposer,
  registerAttachedFolder,
  subscribeFolderRegistry,
} from "./folder-registry";

const MAX_NATIVE_UPLOAD_BYTES = 50 * 1024 * 1024;
const TAB_DRAG_THRESHOLD_PX = 8;
const GHOST_ID = "attachly-tab-drag-ghost";
const DROP_ACTIVE_ATTR = "data-attachly-drop-active";
const TAB_DRAG_ROOT_ATTR = "data-attachly-tab-drag";
const TAB_OVER_COMPOSER_ATTR = "data-attachly-tab-over-composer";
const COMPOSER_INPUT_SELECTOR = "[data-composer-input], [data-prompt-editor]";
const TOPBAR_TAB_SELECTOR =
  '[data-testid^="workspace-tab-"]:not([data-testid^="workspace-tab-modified-"]):not([data-testid^="workspace-tab-tooltip-"]):not([data-testid^="workspace-tab-close-"])';
const REGULAR_EMPTY_FILE_EXT_RE =
  /\.(?:txt|md|markdown|json|jsonl|yaml|yml|toml|ini|cfg|conf|env|js|mjs|cjs|ts|mts|cts|tsx|jsx|py|rb|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|php|sh|zsh|bash|fish|css|scss|less|html|htm|xml|svg|csv|tsv|sql|graphql|gql|log|lock|gitignore|dockerignore|editorconfig)$/i;

interface PaseoDesktopWebUtils {
  getPathForFile?: (file: File) => string;
}

interface ActiveComposerZone {
  inputElement: HTMLElement;
  dropContainer: HTMLElement;
  composer: ResolvedComposerProps;
}

interface ResolvedTabDragStart {
  target: ParsedDraggableTabTarget;
  sourceKind: "topbar" | "sidebar";
  sourceBottomY: number;
}

interface ActiveTabDrag extends ResolvedTabDragStart {
  sourceTarget: EventTarget | null;
  startX: number;
  startY: number;
  active: boolean;
  nativeDragCancelled: boolean;
  hoveredZone: ActiveComposerZone | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function getReactFiber(el: Element | null): ReactFiberLike | null {
  // Walk up a few ancestors because Paseo 0.23+'s TipTap [data-prompt-editor] is mounted
  // imperatively inside <EditorContent>'s React wrapper div (which holds __reactFiber$).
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

function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(el);
  return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
}

function isEditableComposerInput(el: HTMLElement): boolean {
  if (el.getAttribute("data-editable") === "false") return false;
  if (el.getAttribute("aria-readonly") === "true") return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) {
    return !el.disabled && !el.readOnly;
  }
  return el.getAttribute("contenteditable") !== "false";
}

function resolveComposerCardContainer(inputEl: HTMLElement): HTMLElement {
  // Walk up ancestors to find the rounded composer box wrapping the input + attachment tray.
  let best = inputEl;
  const inputRect = inputEl.getBoundingClientRect();
  let cur = inputEl.parentElement;
  for (let depth = 0; cur && depth < 9 && cur !== document.body; depth += 1) {
    const rect = cur.getBoundingClientRect();
    if (
      rect.width >= inputRect.width &&
      rect.height >= inputRect.height &&
      rect.height <= Math.max(420, inputRect.height + 240) &&
      rect.width <= window.innerWidth * 0.92
    ) {
      best = cur;
    } else if (rect.height > Math.max(460, inputRect.height + 280)) {
      break;
    }
    cur = cur.parentElement;
  }
  return best;
}

function collectVisibleComposerZones(): ActiveComposerZone[] {
  const inputs = document.querySelectorAll(COMPOSER_INPUT_SELECTOR);
  const zones: ActiveComposerZone[] = [];
  for (let i = 0; i < inputs.length; i += 1) {
    const el = inputs[i];
    if (!(el instanceof HTMLElement)) continue;
    if (!isElementVisible(el) || !isEditableComposerInput(el)) continue;
    const composer = extractComposerFromFiber(getReactFiber(el));
    if (!composer) continue;
    zones.push({
      inputElement: el,
      dropContainer: resolveComposerCardContainer(el),
      composer,
    });
  }
  return zones;
}

function pointInRect(
  x: number,
  y: number,
  rect: DOMRect,
  pad = 0,
): boolean {
  return (
    x >= rect.left - pad &&
    x <= rect.right + pad &&
    y >= rect.top - pad &&
    y <= rect.bottom + pad
  );
}

/** Finds a visible interactive composer strictly under (clientX, clientY) for tab drops. */
function findComposerZoneAtPoint(clientX: number, clientY: number): ActiveComposerZone | null {
  const zones = collectVisibleComposerZones();
  for (const zone of zones) {
    if (pointInRect(clientX, clientY, zone.dropContainer.getBoundingClientRect(), 18)) {
      return zone;
    }
  }
  return null;
}

/**
 * Finds the composer owning a native OS file drop (either directly over the composer or inside
 * the same chat pane's FileDropZone).
 */
function findComposerZoneForOsDrop(
  eventTarget: EventTarget | null,
  clientX: number,
  clientY: number,
): ActiveComposerZone | null {
  const direct = findComposerZoneAtPoint(clientX, clientY);
  if (direct) return direct;

  const targetEl =
    eventTarget instanceof HTMLElement
      ? eventTarget
      : eventTarget instanceof Node
        ? eventTarget.parentElement
        : null;
  if (targetEl) {
    let cur: HTMLElement | null = targetEl;
    for (let depth = 0; cur && depth < 24 && cur !== document.body; depth += 1) {
      const input = cur.querySelector(COMPOSER_INPUT_SELECTOR);
      if (input instanceof HTMLElement && isElementVisible(input) && isEditableComposerInput(input)) {
        const composer = extractComposerFromFiber(getReactFiber(input));
        if (composer) {
          return {
            inputElement: input,
            dropContainer: resolveComposerCardContainer(input),
            composer,
          };
        }
      }
      cur = cur.parentElement;
    }
  }

  const all = collectVisibleComposerZones();
  if (all.length === 1) return all[0]!;
  return null;
}

function decodeFileUri(rawUri: string): string | null {
  const trimmed = rawUri.trim();
  if (!/^file:/i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "file:") return null;
    let pathname = decodeURIComponent(parsed.pathname);
    if (/^\/[a-zA-Z]:[\\/]/.test(pathname)) {
      pathname = pathname.slice(1);
    }
    return pathname || null;
  } catch {
    return null;
  }
}

function extractFileUrisFromDataTransfer(dt: DataTransfer): string[] {
  const raw = dt.getData("text/uri-list") || "";
  if (!raw) return [];
  const out: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const decoded = decodeFileUri(trimmed);
    if (decoded) out.push(decoded);
  }
  return out;
}

function resolveLocalPathForDroppedFile(file: File, uriListPaths: readonly string[], index: number): string | null {
  const desktop = (window as unknown as { paseoDesktop?: { webUtils?: PaseoDesktopWebUtils } })
    .paseoDesktop;
  if (typeof desktop?.webUtils?.getPathForFile === "function") {
    try {
      const resolved = desktop.webUtils.getPathForFile(file);
      if (typeof resolved === "string" && resolved.trim()) {
        return resolved.trim();
      }
    } catch {
      // Fall through to legacy Electron File.path / URI list.
    }
  }

  const legacyPath = (file as unknown as { path?: unknown }).path;
  if (typeof legacyPath === "string" && legacyPath.trim()) {
    return legacyPath.trim();
  }

  const byIndex = uriListPaths[index];
  if (byIndex) return byIndex;

  if (file.name && uriListPaths.length > 0) {
    const byName = uriListPaths.find((p) => p.endsWith(`/${file.name}`) || p === file.name);
    if (byName) return byName;
  }
  return null;
}

function isWebkitDirectoryItem(item: DataTransferItem | undefined): boolean {
  if (!item) return false;
  const withEntry = item as DataTransferItem & {
    webkitGetAsEntry?: () => { isDirectory?: boolean } | null;
  };
  if (typeof withEntry.webkitGetAsEntry !== "function") return false;
  try {
    return Boolean(withEntry.webkitGetAsEntry()?.isDirectory);
  } catch {
    return false;
  }
}

function classifyUnsupportedDropItem(
  file: File,
  item: DataTransferItem | undefined,
  localPath: string | null,
): PathReferenceKind | null {
  const candidatePath = localPath || file.name;
  if (isMacAppBundlePath(candidatePath)) {
    return "app";
  }
  if (isWebkitDirectoryItem(item)) {
    return "folder";
  }
  if (file.size > MAX_NATIVE_UPLOAD_BYTES) {
    return "file";
  }
  // On macOS Electron, unreadable aliases, bundles, or special files often arrive with size 0 and empty MIME.
  if (file.size === 0 && !file.type && localPath && !REGULAR_EMPTY_FILE_EXT_RE.test(localPath)) {
    return "item";
  }
  return null;
}

function attachPathReferences(
  zone: ActiveComposerZone,
  refs: readonly { path: string; kind: PathReferenceKind; title?: string }[],
): void {
  if (refs.length === 0) return;
  for (const ref of refs) {
    if (ref.kind === "folder") {
      registerAttachedFolder(ref.path);
    }
  }
  zone.composer.onChangeAttachments((prev) => {
    let next = Array.isArray(prev) ? [...prev] : [];
    for (const ref of refs) {
      const built = buildPathReferenceAttachment(ref);
      if (built) {
        next = appendPathReferenceAttachment(next, built);
      }
    }
    return next;
  });
}

function attachWorkspaceFile(
  zone: ActiveComposerZone,
  input: { path: string; selection: WorkspaceFileSelection },
): void {
  const cleanPath = input.path.trim();
  if (!cleanPath) return;
  const selKey =
    input.selection.kind === "line_range"
      ? `${input.selection.startLine}-${input.selection.endLine}`
      : "whole";
  zone.composer.onChangeAttachments((prev) => {
    const list = Array.isArray(prev) ? [...prev] : [];
    const dup = list.some((entry) => {
      const rec = asRecord(entry);
      if (rec?.kind !== "workspace_file" || rec.path !== cleanPath) return false;
      const prevSel = asRecord(rec.selection);
      const prevKey =
        prevSel?.kind === "line_range" &&
        typeof prevSel.startLine === "number" &&
        typeof prevSel.endLine === "number"
          ? `${prevSel.startLine}-${prevSel.endLine}`
          : "whole";
      return prevKey === selKey;
    });
    if (dup) return list;
    return [
      ...list,
      {
        kind: "workspace_file",
        path: cleanPath,
        selection: input.selection,
      },
    ];
  });
}

function attachDraggableTabTarget(
  zone: ActiveComposerZone,
  target: ParsedDraggableTabTarget,
): void {
  if (target.kind === "file") {
    attachWorkspaceFile(zone, { path: target.id, selection: { kind: "whole_file" } });
    return;
  }

  const built = buildPaseoTabAttachment({
    kind: target.kind,
    id: target.id,
    title: target.title,
    parentAgentId: target.parentAgentId,
  });
  if (!built) return;
  zone.composer.onChangeAttachments((prev) => {
    const list = Array.isArray(prev) ? prev : [];
    return appendPaseoTabAttachment(list, built);
  });
}

function extractReadableTitle(el: HTMLElement): string | undefined {
  const aria = el.getAttribute("aria-label")?.trim();
  if (aria) return aria;
  const text = (el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  return text.slice(0, 64);
}

function extractTabTargetFromFiber(
  el: Element,
  fallbackTitle?: string,
  allowWorkspace = false,
): ParsedDraggableTabTarget | null {
  let fiber = getReactFiber(el);
  for (let depth = 0; fiber && depth < 28; depth += 1, fiber = fiber.return ?? null) {
    const props = asRecord(fiber.memoizedProps);
    if (!props) continue;

    // Paseo topbar tab item: entry.target / tab.target / target
    const targetCandidate =
      asRecord(asRecord(props.entry)?.target) ??
      asRecord(asRecord(props.tab)?.target) ??
      asRecord(props.target);
    if (targetCandidate && typeof targetCandidate.kind === "string") {
      if (targetCandidate.kind === "agent" && typeof targetCandidate.agentId === "string" && targetCandidate.agentId) {
        return { kind: "agent", id: targetCandidate.agentId, ...(fallbackTitle ? { title: fallbackTitle } : {}) };
      }
      if (targetCandidate.kind === "terminal" && typeof targetCandidate.terminalId === "string" && targetCandidate.terminalId) {
        return { kind: "terminal", id: targetCandidate.terminalId, ...(fallbackTitle ? { title: fallbackTitle } : {}) };
      }
      if (targetCandidate.kind === "browser" && typeof targetCandidate.browserId === "string" && targetCandidate.browserId) {
        return { kind: "browser", id: targetCandidate.browserId, ...(fallbackTitle ? { title: fallbackTitle } : {}) };
      }
      if (targetCandidate.kind === "file" && typeof targetCandidate.path === "string" && targetCandidate.path) {
        return { kind: "file", id: targetCandidate.path, ...(fallbackTitle ? { title: fallbackTitle } : {}) };
      }
      if (targetCandidate.kind === "commit_diff" && typeof targetCandidate.sha === "string" && targetCandidate.sha) {
        return { kind: "commit", id: targetCandidate.sha, ...(fallbackTitle ? { title: fallbackTitle } : {}) };
      }
    }

    // Sidebarly SessionRow / TerminalRow / WorkspaceGroupRow
    const agentRef = asRecord(props.agentRef);
    if (agentRef && typeof agentRef.id === "string" && agentRef.id) {
      return { kind: "agent", id: agentRef.id, ...(fallbackTitle ? { title: fallbackTitle } : {}) };
    }
    const terminalRef = asRecord(props.terminalRef);
    if (terminalRef && typeof terminalRef.id === "string" && terminalRef.id) {
      return { kind: "terminal", id: terminalRef.id, ...(fallbackTitle ? { title: fallbackTitle } : {}) };
    }
    const browserRef = asRecord(props.browserRef);
    if (browserRef && typeof browserRef.id === "string" && browserRef.id) {
      return { kind: "browser", id: browserRef.id, ...(fallbackTitle ? { title: fallbackTitle } : {}) };
    }

    // Native Paseo sidebar rows
    const agentObj = asRecord(props.agent);
    if (agentObj && typeof agentObj.id === "string" && agentObj.id && typeof props.onPress === "function") {
      const title = typeof agentObj.title === "string" && agentObj.title.trim() ? agentObj.title.trim() : fallbackTitle;
      return { kind: "agent", id: agentObj.id, ...(title ? { title } : {}) };
    }
    const termObj = asRecord(props.terminal);
    if (termObj && typeof termObj.id === "string" && termObj.id && typeof props.onPress === "function") {
      const title = typeof termObj.title === "string" && termObj.title.trim() ? termObj.title.trim() : fallbackTitle;
      return { kind: "terminal", id: termObj.id, ...(title ? { title } : {}) };
    }
    const browserObj = asRecord(props.browser);
    if (browserObj && typeof browserObj.id === "string" && browserObj.id && typeof props.onPress === "function") {
      const title = typeof browserObj.title === "string" && browserObj.title.trim() ? browserObj.title.trim() : fallbackTitle;
      return { kind: "browser", id: browserObj.id, ...(title ? { title } : {}) };
    }

    if (allowWorkspace) {
      const wsRef = asRecord(props.workspaceRef);
      if (wsRef && typeof wsRef.id === "string" && wsRef.id) {
        return { kind: "workspace", id: wsRef.id, ...(fallbackTitle ? { title: fallbackTitle } : {}) };
      }
      const wsObj = asRecord(props.workspace);
      if (wsObj && typeof wsObj.id === "string" && wsObj.id) {
        const title = typeof wsObj.name === "string" && wsObj.name.trim() ? wsObj.name.trim() : fallbackTitle;
        return { kind: "workspace", id: wsObj.id, ...(title ? { title } : {}) };
      }
    }
  }
  return null;
}

function isIgnoredTabSubControl(target: HTMLElement, tabRoot: HTMLElement | null): boolean {
  if (
    target.closest(
      '[data-testid^="workspace-"][data-testid*="-close-"], [data-sidebarly-no-drag="1"], input, textarea, [contenteditable="true"]',
    )
  ) {
    return true;
  }
  const nestedBtn = target.closest('button, [role="button"]');
  if (nestedBtn && tabRoot && nestedBtn !== tabRoot && tabRoot.contains(nestedBtn)) {
    // Allow clicking on a tab's own label/icon wrapper, skip close/menu icon buttons.
    const label = nestedBtn.getAttribute("aria-label") || "";
    if (/close|delete|remove|menu|more|pin|archive|new /i.test(label)) {
      return true;
    }
  }
  return false;
}

function resolveDraggableTabFromPointerTarget(
  rawTarget: EventTarget | null,
): ResolvedTabDragStart | null {
  const el =
    rawTarget instanceof HTMLElement
      ? rawTarget
      : rawTarget instanceof Node
        ? rawTarget.parentElement
        : null;
  if (!el) return null;

  // Never initiate tab drag from inside a composer, chat scroll, menu, or modal.
  if (
    el.closest(
      `${COMPOSER_INPUT_SELECTOR}, [data-testid="agent-chat-scroll"], [role="menu"], [role="dialog"]`,
    )
  ) {
    return null;
  }

  // 1. Paseo Topbar Tab
  const topbarTab = el.closest(TOPBAR_TAB_SELECTOR) as HTMLElement | null;
  if (topbarTab) {
    if (isIgnoredTabSubControl(el, topbarTab)) return null;
    const testId = topbarTab.getAttribute("data-testid") || "";
    const title = extractReadableTitle(topbarTab);
    const parsed = parseWorkspaceTabTestId(testId, title) ?? extractTabTargetFromFiber(topbarTab, title, false);
    if (!parsed) return null;
    return {
      target: parsed,
      sourceKind: "topbar",
      sourceBottomY: topbarTab.getBoundingClientRect().bottom,
    };
  }

  // 2. Sidebarly Sidebar Row (handles top-level tabs + nested subagents via fiber, then drag key)
  const sidebarlyBlock = el.closest("[data-sidebarly-drag-key]") as HTMLElement | null;
  if (sidebarlyBlock) {
    if (isIgnoredTabSubControl(el, sidebarlyBlock)) return null;
    const rowButton = (el.closest('[role="button"]') as HTMLElement | null) ?? sidebarlyBlock;
    const title = extractReadableTitle(rowButton);
    // Check fiber on the exact clicked row first so nested subagent rows pick the subagent, not parent.
    const fromFiber = extractTabTargetFromFiber(rowButton, title, false);
    const target =
      fromFiber ??
      parseSidebarlyDragKey(sidebarlyBlock.getAttribute("data-sidebarly-drag-key") || "", title) ??
      extractTabTargetFromFiber(rowButton, title, true);
    if (!target) return null;
    return {
      target,
      sourceKind: "sidebar",
      sourceBottomY: rowButton.getBoundingClientRect().bottom,
    };
  }

  // 3. Native Paseo Sidebar Row (workspace or session/terminal row inside sidebar)
  const nativeWsRow = el.closest('[data-testid^="sidebar-workspace-row-"]') as HTMLElement | null;
  if (nativeWsRow) {
    if (isIgnoredTabSubControl(el, nativeWsRow)) return null;
    const title = extractReadableTitle(nativeWsRow);
    const target = extractTabTargetFromFiber(nativeWsRow, title, true);
    if (!target) return null;
    return {
      target,
      sourceKind: "sidebar",
      sourceBottomY: nativeWsRow.getBoundingClientRect().bottom,
    };
  }

  // Fallback for Sidebarly/native rows without drag-key (e.g. when manual drag is disabled or in top status bar)
  const clickedBtn = el.closest('[role="button"]') as HTMLElement | null;
  if (clickedBtn) {
    const rect = clickedBtn.getBoundingClientRect();
    // Limit fallback fiber inspection to compact sidebar-shaped rows on the left edge.
    if (rect.width > 0 && rect.width <= 460 && rect.height > 0 && rect.height <= 64 && rect.left < 460) {
      if (isIgnoredTabSubControl(el, clickedBtn)) return null;
      const title = extractReadableTitle(clickedBtn);
      const target = extractTabTargetFromFiber(clickedBtn, title, false);
      if (!target) return null;
      return {
        target,
        sourceKind: "sidebar",
        sourceBottomY: rect.bottom,
      };
    }
  }

  return null;
}

function suppressNextClickOnce(): void {
  const blockClick = (ev: MouseEvent) => {
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
    cleanup();
  };
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    window.removeEventListener("click", blockClick, true);
  };
  window.addEventListener("click", blockClick, true);
  timer = setTimeout(cleanup, 160);
}

function buildGhostLabel(target: ParsedDraggableTabTarget): string {
  const kindLabel = target.kind === "file" ? "File" : formatPaseoTabKindLabel(target.kind);
  const name = target.title || target.id;
  const short = name.length > 36 ? `${name.slice(0, 35)}…` : name;
  return `Attach ${kindLabel.toLowerCase()} · ${short}`;
}

/**
 * Installs Attachly's universal drag-and-drop controller on desktop/web:
 * 1. Any unsupported OS drop (macOS .app bundles, folders, >50MB or unreadable files) attaches
 *    cleanly as a lightweight path reference instead of failing upload or bloating context.
 * 2. Dragging any Paseo tab from topbar or sidebar (Sidebarly or native) onto a composer attaches
 *    its Paseo agent/terminal/browser/workspace/file/commit reference cleanly.
 */
export function installUniversalDropController(): () => void {
  if (Platform.OS !== "web" || typeof window === "undefined" || typeof document === "undefined") {
    return () => {};
  }

  const syntheticDrops = new WeakSet<Event>();
  const syntheticCancels = new WeakSet<Event>();
  let tabDrag: ActiveTabDrag | null = null;
  let ghostEl: HTMLDivElement | null = null;
  let workspaceLinkDropContainer: HTMLElement | null = null;

  const clearWorkspaceLinkHighlight = () => {
    if (workspaceLinkDropContainer) {
      workspaceLinkDropContainer.removeAttribute(DROP_ACTIVE_ATTR);
      workspaceLinkDropContainer = null;
    }
  };

  const setRootFlag = (attr: string, enabled: boolean) => {
    if (enabled) {
      document.documentElement.setAttribute(attr, "true");
    } else {
      document.documentElement.removeAttribute(attr);
    }
  };

  const clearHoveredHighlight = () => {
    if (tabDrag?.hoveredZone) {
      tabDrag.hoveredZone.dropContainer.removeAttribute(DROP_ACTIVE_ATTR);
      tabDrag.hoveredZone = null;
    }
    setRootFlag(TAB_OVER_COMPOSER_ATTR, false);
  };

  const hideGhost = () => {
    if (ghostEl) {
      ghostEl.style.display = "none";
    }
  };

  const showGhost = (label: string, clientX: number, clientY: number) => {
    if (!ghostEl || !ghostEl.isConnected) {
      const existing = document.getElementById(GHOST_ID) as HTMLDivElement | null;
      existing?.remove();
      ghostEl = document.createElement("div");
      ghostEl.id = GHOST_ID;
      ghostEl.className = "attachly-drag-ghost";
      document.body.appendChild(ghostEl);
    }
    ghostEl.textContent = label;
    ghostEl.style.display = "inline-flex";
    const x = Math.min(window.innerWidth - 240, Math.max(12, clientX + 14));
    const y = Math.min(window.innerHeight - 40, Math.max(12, clientY + 14));
    ghostEl.style.left = `${Math.round(x)}px`;
    ghostEl.style.top = `${Math.round(y)}px`;
  };

  const resetTabDrag = () => {
    clearHoveredHighlight();
    hideGhost();
    setRootFlag(TAB_DRAG_ROOT_ATTR, false);
    tabDrag = null;
  };

  // Cleanly tear down Paseo's active @dnd-kit (v0.22 on document) or @/dnd (v0.23 on window) tab drag.
  const cancelNativeTabDrag = (pointerId: number, sourceTarget?: EventTarget | null) => {
    try {
      const dispatchOn = (target: EventTarget) => {
        const cancelEvent =
          typeof PointerEvent !== "undefined"
            ? new PointerEvent("pointercancel", {
                pointerId,
                isPrimary: true,
                bubbles: true,
                cancelable: true,
              })
            : new Event("pointercancel", { bubbles: true, cancelable: true });
        syntheticCancels.add(cancelEvent);
        target.dispatchEvent(cancelEvent);
      };
      // Dispatching on a connected Element or document hits @dnd-kit's document listener AND bubbles to window (@/dnd).
      if (sourceTarget instanceof Element && sourceTarget.isConnected) {
        dispatchOn(sourceTarget);
      } else {
        dispatchOn(document);
      }
    } catch {
      // Ignore synthetic PointerEvent construction errors in non-standard environments.
    }
  };

  const handleWorkspaceLinkDragOverCapture = (event: DragEvent) => {
    const dt = event.dataTransfer;
    if (!dt) return;
    const types = Array.from(dt.types ?? []);
    if (!types.includes(WORKSPACE_FILE_DRAG_MIME)) return;
    const zone = findComposerZoneForOsDrop(event.target, event.clientX, event.clientY);
    if (!zone) {
      clearWorkspaceLinkHighlight();
      return;
    }
    // Paseo 0.23+'s FileDropZone only accepts OS "Files" drags; allow HTML5 workspace-file link drops here.
    event.preventDefault();
    dt.dropEffect = "copy";
    if (workspaceLinkDropContainer !== zone.dropContainer) {
      clearWorkspaceLinkHighlight();
      workspaceLinkDropContainer = zone.dropContainer;
      workspaceLinkDropContainer.setAttribute(DROP_ACTIVE_ATTR, "true");
    }
  };

  const handleOsDropCapture = (event: DragEvent) => {
    clearWorkspaceLinkHighlight();
    if (syntheticDrops.has(event)) return;
    const dt = event.dataTransfer;
    if (!dt) return;

    const types = Array.from(dt.types ?? []);
    const zone = findComposerZoneForOsDrop(event.target, event.clientX, event.clientY);
    if (!zone) return;

    // Handle HTML5 workspace-file payloads (assistant file links & v0.22 folder drags) directly so they work in Paseo 0.23+.
    if (types.includes(WORKSPACE_FILE_DRAG_MIME)) {
      const payload = parseWorkspaceFileDragPayload(dt.getData(WORKSPACE_FILE_DRAG_MIME) || "");
      if (!payload) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      attachWorkspaceFile(zone, { path: payload.path, selection: payload.selection });
      zone.inputElement.focus();
      return;
    }

    const files = Array.from(dt.files ?? []);
    const items = Array.from(dt.items ?? []);
    const uriListPaths = extractFileUrisFromDataTransfer(dt);

    const pathRefs: { path: string; kind: PathReferenceKind; title?: string }[] = [];
    const supportedFiles: File[] = [];

    if (files.length > 0) {
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i]!;
        const item = items[i];
        const localPath = resolveLocalPathForDroppedFile(file, uriListPaths, i);
        const unsupportedKind = classifyUnsupportedDropItem(file, item, localPath);
        if (unsupportedKind && (localPath || file.name)) {
          pathRefs.push({
            path: localPath || file.name,
            kind: unsupportedKind,
            title: file.name || undefined,
          });
        } else {
          supportedFiles.push(file);
        }
      }
    } else if (uriListPaths.length > 0) {
      for (const uriPath of uriListPaths) {
        pathRefs.push({
          path: uriPath,
          kind: isMacAppBundlePath(uriPath) ? "app" : "item",
        });
      }
    }

    if (pathRefs.length === 0) return;

    event.preventDefault();
    event.stopImmediatePropagation();

    attachPathReferences(zone, pathRefs);
    zone.inputElement.focus();

    // Dispatch a clean synthetic drop carrying only supported files (or empty) so Paseo clears its
    // FileDropBackdrop and still uploads any normal files included in a mixed drop.
    try {
      const nextDt = typeof DataTransfer !== "undefined" ? new DataTransfer() : undefined;
      if (nextDt) {
        for (const file of supportedFiles) {
          nextDt.items.add(file);
        }
      }
      const synthetic = new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        clientX: event.clientX,
        clientY: event.clientY,
        ...(nextDt ? { dataTransfer: nextDt } : {}),
      });
      syntheticDrops.add(synthetic);
      const targetNode = event.target instanceof EventTarget ? event.target : zone.dropContainer;
      targetNode.dispatchEvent(synthetic);
    } catch {
      // Best-effort backdrop reset.
    }
  };

  const handlePointerDownCapture = (event: PointerEvent) => {
    if (event.button !== 0 || event.pointerType === "touch") return;
    resetTabDrag();
    if (!getDragTabToAttach()) return;
    const resolved = resolveDraggableTabFromPointerTarget(event.target);
    if (!resolved) return;
    tabDrag = {
      ...resolved,
      sourceTarget: event.target,
      startX: event.clientX,
      startY: event.clientY,
      active: false,
      nativeDragCancelled: false,
      hoveredZone: null,
    };
  };

  const handlePointerMoveCapture = (event: PointerEvent) => {
    if (!tabDrag) return;
    if (!getDragTabToAttach()) {
      resetTabDrag();
      return;
    }
    if (!tabDrag.active) {
      if (Math.hypot(event.clientX - tabDrag.startX, event.clientY - tabDrag.startY) < TAB_DRAG_THRESHOLD_PX) {
        return;
      }
      tabDrag.active = true;
      setRootFlag(TAB_DRAG_ROOT_ATTR, true);
    }

    const hovered = findComposerZoneAtPoint(event.clientX, event.clientY);

    // Once a topbar tab leaves the tab bar downward (or hovers any composer), immediately cancel Paseo's
    // native drag on document/window so WorkspaceTabDragGhost never trails or gets glued to the cursor.
    if (
      !tabDrag.nativeDragCancelled &&
      (hovered !== null ||
        (tabDrag.sourceKind === "topbar" && event.clientY > tabDrag.sourceBottomY + 12))
    ) {
      tabDrag.nativeDragCancelled = true;
      cancelNativeTabDrag(event.pointerId, tabDrag.sourceTarget);
    }

    if (hovered !== tabDrag.hoveredZone) {
      if (tabDrag.hoveredZone) {
        tabDrag.hoveredZone.dropContainer.removeAttribute(DROP_ACTIVE_ATTR);
      }
      tabDrag.hoveredZone = hovered;
      if (hovered) {
        hovered.dropContainer.setAttribute(DROP_ACTIVE_ATTR, "true");
      }
      setRootFlag(TAB_OVER_COMPOSER_ATTR, Boolean(hovered));
    }

    if (hovered) {
      showGhost(buildGhostLabel(tabDrag.target), event.clientX, event.clientY);
    } else {
      hideGhost();
    }
  };

  const handlePointerUpCapture = (event: PointerEvent) => {
    if (!tabDrag) return;
    const current = tabDrag;
    const dropZone = current.active
      ? current.hoveredZone ?? findComposerZoneAtPoint(event.clientX, event.clientY)
      : null;
    resetTabDrag();

    if (!current.active || !getDragTabToAttach()) return;

    if (dropZone) {
      attachDraggableTabTarget(dropZone, current.target);
      markTabAttachedToComposer();
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!current.nativeDragCancelled) {
        cancelNativeTabDrag(event.pointerId, current.sourceTarget);
      }
      suppressNextClickOnce();
      dropZone.inputElement.focus();
      return;
    }

    // Released a topbar tab below its tab strip (outside any composer): ensure native drag is cancelled.
    if (current.sourceKind === "topbar" && event.clientY > current.sourceBottomY + 12) {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (!current.nativeDragCancelled) {
        cancelNativeTabDrag(event.pointerId, current.sourceTarget);
      }
      suppressNextClickOnce();
    }
  };

  const handlePointerCancelCapture = (event: Event) => {
    if (syntheticCancels.has(event)) return;
    resetTabDrag();
  };

  const handleKeyDownCapture = (event: KeyboardEvent) => {
    if (event.key === "Escape" && tabDrag) {
      resetTabDrag();
    }
  };

  const stopRegistry = subscribeFolderRegistry(() => {
    if (!getDragTabToAttach() && tabDrag) {
      resetTabDrag();
    }
  });

  window.addEventListener("dragover", handleWorkspaceLinkDragOverCapture, true);
  window.addEventListener("dragend", clearWorkspaceLinkHighlight, true);
  window.addEventListener("drop", handleOsDropCapture, true);
  window.addEventListener("pointerdown", handlePointerDownCapture, true);
  window.addEventListener("pointermove", handlePointerMoveCapture, true);
  window.addEventListener("pointerup", handlePointerUpCapture, true);
  window.addEventListener("pointercancel", handlePointerCancelCapture, true);
  window.addEventListener("keydown", handleKeyDownCapture, true);
  window.addEventListener("blur", resetTabDrag);

  return () => {
    stopRegistry();
    clearWorkspaceLinkHighlight();
    resetTabDrag();
    ghostEl?.remove();
    ghostEl = null;
    window.removeEventListener("dragover", handleWorkspaceLinkDragOverCapture, true);
    window.removeEventListener("dragend", clearWorkspaceLinkHighlight, true);
    window.removeEventListener("drop", handleOsDropCapture, true);
    window.removeEventListener("pointerdown", handlePointerDownCapture, true);
    window.removeEventListener("pointermove", handlePointerMoveCapture, true);
    window.removeEventListener("pointerup", handlePointerUpCapture, true);
    window.removeEventListener("pointercancel", handlePointerCancelCapture, true);
    window.removeEventListener("keydown", handleKeyDownCapture, true);
    window.removeEventListener("blur", resetTabDrag);
  };
}
