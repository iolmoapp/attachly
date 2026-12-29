import {
  Fragment,
  createContext,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { Platform, Pressable, Text, View } from "react-native";
import * as jsxRuntimeNs from "react/jsx-runtime";
import { Icon, Markdown } from "@getpaseo/plugin/client/ui";
import {
  extractComposerAttachments,
  extractComposerFromFiber,
  type OnChangeAttachmentsFn,
  type ReactFiberLike,
} from "../shared/composer-fiber";
import {
  applyAttachmentRemovalToText,
  applyAttachmentTagReplacement,
  buildAttachmentMentionItems,
  buildComposerPillLookup,
  buildSentMessagePillLookup,
  computePillBackspaceDeletion,
  diffAttachmentMentions,
  extractWorkspacePathFromAttachment,
  filterAttachmentMentionItems,
  findActiveAtMention,
  findPillRanges,
  formatPaseoTabKindLabel,
  formatPaseoTabSubtitle,
  formatQuoteSubtitle,
  parseMessageQuoteText,
  parsePaseoTabReferenceText,
  parsePathReferenceText,
  parseWorkspaceFileWireAttachment,
  resolveEditingActiveMention,
  segmentTextWithPills,
  splitFlattenedPromptAttachments,
  stripQuotesFromAtToken,
  type AttachmentAutocompleteOption,
  type AttachmentMentionItem,
  type MentionRange,
  type MessageQuoteSource,
  type ParsedPaseoTabRef,
  type PathReferenceKind,
  type PillDescriptor,
} from "../shared/mentions";
import {
  WORKSPACE_FILE_DRAG_MIME,
  buildAbsoluteFolderPath,
  parseAssistantFileLinkTarget,
  serializeFolderDragPayload,
  serializeWorkspaceFileDragPayload,
} from "../shared/paths";
import {
  addQuoteToLiveComposer,
  getAttachlyIconUri,
  getAttachedFolderPaths,
  getDragTabToAttach,
  getFolderRegistryVersion,
  getQuotedMessageMeta,
  getWorkspaceRoot,
  isAttachedFolder,
  lookupRecoveredUserMessage,
  registerAttachedFolder,
  registerLiveComposer,
  registerQuotedMessage,
  rememberWorkspaceRoot,
  requestAgentMessageAttachments,
  subscribeFolderRegistry,
  wasTabJustAttachedToComposer,
} from "./folder-registry";
import { AttachlyNativeComposerInput, AttachlyNativeMessageText } from "./native-editor";
import { AttachlyRichComposerInput } from "./rich-editor";
import { installSelectionQuoteController } from "./selection-quote";
import { installAttachlyStyles } from "./styles";
import { installUniversalDropController } from "./universal-drop";

type JsxFn = (type: unknown, props: Record<string, unknown>, key?: unknown) => unknown;

interface MutableJsxRuntime {
  jsx: JsxFn;
  jsxs: JsxFn;
  [key: symbol]: unknown;
}

interface PatchedRuntimeState {
  origJsx: JsxFn;
  origJsxs: JsxFn;
  wrappedJsx: JsxFn;
  wrappedJsxs: JsxFn;
  refCount: number;
  disposeSideEffects: (() => void) | null;
}

interface ComposerTextSource {
  subscribe(listener: () => void): () => void;
  getSnapshot(): string;
}

interface CursorStoreLike {
  subscribe(listener: () => void): () => void;
  getState(): number;
}

interface RecallLike {
  isShowing(text: string): boolean;
}

interface InputSnapshot {
  text: string;
  selection: { start: number; end: number };
}

interface ComposerKeyPressEvent {
  key: string;
  hasModifier?: boolean;
  preventDefault(): void;
  input?: InputSnapshot;
}

interface ComposerAutocompleteHandle {
  onKeyPress(event: ComposerKeyPressEvent): boolean;
}

interface MessageInputRefLike {
  focus?: () => void;
  getInputSnapshot?: () => InputSnapshot;
  replaceText?: (text: string, selection?: { start: number; end: number }) => void;
}

interface PopoverOverride {
  visible: boolean;
  options: readonly AttachmentAutocompleteOption[];
  selectedIndex: number;
  onSelect: (option: { id: string }) => void;
  status: { kind: "empty"; message: string } | null;
}

interface ExplorerContextValue {
  serverId: string;
  workspaceRoot: string;
}

interface FolderRowContextValue {
  serverId: string;
  workspaceId: string | null | undefined;
  fullFolderPath: string;
  testID: string | undefined;
  onAddFolderToChat?: () => void;
  hasNativeDndDraggableRef: { current: boolean };
}

interface FolderMenuContextValue {
  anchorTestID: string;
  addToChatTestID: string;
  onAddFolderToChat: () => void;
}

interface WebDragEventLike {
  dataTransfer?: {
    effectAllowed: string;
    clearData?(format?: string): void;
    setData(type: string, data: string): void;
  } | null;
}

interface WebElementLike {
  draggable: boolean;
  parentElement: WebElementLike | null;
  addEventListener(type: string, listener: (event: unknown) => void, capture?: boolean): void;
  removeEventListener(type: string, listener: (event: unknown) => void, capture?: boolean): void;
  removeAttribute(name: string): void;
  getAttribute(name: string): string | null;
  closest(selector: string): WebElementLike | null;
  querySelector(selector: string): WebElementLike | null;
  querySelectorAll(selector: string): ArrayLike<WebElementLike>;
}

const PATCH_STATE_KEY = Symbol.for("attachly.jsxPatch.v1");
const REFERENCE_ACTION_ORDER = ["copy-path", "copy-relative-path", "reveal", "download"] as const;
const FALLBACK_MUTED_ICON_COLOR = "#8e8e93";

function readComputedColor(el: WebElementLike | null, prop: "stroke" | "color"): string | null {
  if (!el) return null;
  const getCS = (globalThis as unknown as { getComputedStyle?: (node: WebElementLike) => Record<string, string> })
    .getComputedStyle;
  if (typeof getCS !== "function") return null;
  const val = getCS(el)?.[prop];
  if (!val || val === "none" || val === "transparent" || val === "rgba(0, 0, 0, 0)") return null;
  return val;
}

/** Matches Paseo's live theme muted icon color synchronously before paint on web/desktop. */
function MutedIcon({ name, size }: { name: string; size: number }) {
  const hostRef = useRef<unknown>(null);
  const [resolved, setResolved] = useState<{ color: string; muted: boolean }>({
    color: FALLBACK_MUTED_ICON_COLOR,
    muted: false,
  });

  useLayoutEffect(() => {
    if (Platform.OS !== "web") return;
    const host = hostRef.current as WebElementLike | null;
    if (!host) return;

    // 1. Prefer the exact stroke of a sibling icon inside the same menu or composer chip tray.
    const menu = host.closest('[role="menu"]');
    if (menu) {
      const svgs = menu.querySelectorAll("svg");
      for (let i = 0; i < svgs.length; i += 1) {
        const svg = svgs[i]!;
        if (host.querySelector("svg") === svg) continue;
        const stroke = svg.getAttribute("stroke") || readComputedColor(svg, "stroke");
        if (stroke && stroke !== "currentColor" && stroke !== "none") {
          setResolved((prev) => (prev.color === stroke && !prev.muted ? prev : { color: stroke, muted: false }));
          return;
        }
      }
    }

    // 2. Fallback: inherit the surrounding row's label text color with muted opacity.
    const row = host.closest('[role="menuitem"]') ?? host.parentElement?.parentElement ?? host.parentElement;
    const textNode = row?.querySelector('[dir="auto"]') ?? row;
    const textColor = readComputedColor(textNode, "color");
    if (textColor) {
      setResolved((prev) => (prev.color === textColor && prev.muted ? prev : { color: textColor, muted: true }));
    }
  }, []);

  return (
    <View ref={hostRef as Ref<View>} style={resolved.muted ? { opacity: 0.65 } : undefined}>
      <Icon name={name} size={size} color={resolved.color} />
    </View>
  );
}

interface RestoredWorkspaceDisplayInfo {
  path: string;
  subtitle: string;
  isFolder: boolean;
}

interface CustomTextAttachmentDisplayInfo {
  type: string;
  subtitle: string;
  iconName: string;
}

interface ComposerEditorContextValue {
  pillLookup: ReadonlyMap<string, PillDescriptor>;
  activeMention: MentionRange | null;
  lastInsertedPillEndRef: { current: number | null };
  suppressedMentionStartRef?: { current: number | null };
  placedPillsRef?: { current: Set<string> };
  userInputRef?: { current: string };
  restoredWorkspaceByTitle: ReadonlyMap<string, RestoredWorkspaceDisplayInfo>;
  customAttachmentByTitle: ReadonlyMap<string, CustomTextAttachmentDisplayInfo>;
  textSource?: ComposerTextSource;
}

interface AnchorAttachmentsContextValue {
  rawAttachments: readonly unknown[];
  lastInsertedPillEndRef: { current: number | null };
  suppressedMentionStartRef: { current: number | null };
  placedPillsRef: { current: Set<string> };
}

interface UserMessageContextValue {
  agentId?: string;
  serverId?: string;
  messageText: string;
  pillLookup: ReadonlyMap<string, PillDescriptor>;
  hasAttachments: boolean;
  folderByTitle: ReadonlyMap<string, string>;
  quoteSourceByTitle: ReadonlyMap<string, MessageQuoteSource>;
  customAttachmentByTitle: ReadonlyMap<string, CustomTextAttachmentDisplayInfo>;
}

interface AssistantMessageContextValue {
  serverId?: string;
  agentId?: string;
}

interface NativeContextMenuItem {
  text: string;
  icon?: string;
  visible?: boolean;
  onPress: (event: { text: string; selection?: { start: number; end: number } }) => void;
}

interface AssistantFileLinkContextValue {
  serverId: string;
  workspaceId: string | null;
  workspaceRoot: string;
  relativePathBase?: string;
}

interface MarkdownLinkContextValue {
  destinationRef: { current: string | null };
}

const AttachlyPopoverCtx = createContext<PopoverOverride | null>(null);
const AttachlyComposerEditorCtx = createContext<ComposerEditorContextValue | null>(null);
const AttachlyInsideNativeComposerInputCtx = createContext<boolean>(false);
const AttachlyInsideComposerObserverCtx = createContext<boolean>(false);
const AttachlyAnchorAttachmentsCtx = createContext<AnchorAttachmentsContextValue | null>(null);
const AttachlyUserMessageCtx = createContext<UserMessageContextValue | null>(null);
const AttachlyAssistantMessageCtx = createContext<AssistantMessageContextValue | null>(null);
const AttachlyPluginTimelineCtx = createContext<{ serverId?: string; agentId?: string } | null>(null);
const AttachlyInsidePressableCtx = createContext<boolean>(false);
const AttachlyInsidePluginTextCtx = createContext<boolean>(false);
const AttachlyInsideNativeMarkdownCtx = createContext<boolean>(false);
const AttachlyExplorerCtx = createContext<ExplorerContextValue | null>(null);
const AttachlyFolderRowCtx = createContext<FolderRowContextValue | null>(null);
const AttachlyFolderMenuCtx = createContext<FolderMenuContextValue | null>(null);
const AttachlyAssistantFileLinkCtx = createContext<AssistantFileLinkContextValue | null>(null);
const AttachlyMarkdownLinkCtx = createContext<MarkdownLinkContextValue | null>(null);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T): void {
  if (!ref) return;
  if (typeof ref === "function") {
    ref(value);
    return;
  }
  (ref as { current: T }).current = value;
}

function resolveMutableJsxRuntime(): MutableJsxRuntime | null {
  const candidates: MutableJsxRuntime[] = [];
  let cur: unknown = jsxRuntimeNs;
  for (let depth = 0; depth < 5 && cur && typeof cur === "object"; depth += 1) {
    const obj = cur as MutableJsxRuntime & { default?: unknown };
    if (typeof obj.jsx === "function" && typeof obj.jsxs === "function") {
      candidates.push(obj);
    }
    if (obj.default && obj.default !== cur) {
      cur = obj.default;
    } else {
      break;
    }
  }
  // Patch the deepest real module.exports rather than an ESM interop wrapper.
  for (let i = candidates.length - 1; i >= 0; i -= 1) {
    const candidate = candidates[i]!;
    const jsxDesc = Object.getOwnPropertyDescriptor(candidate, "jsx");
    const jsxsDesc = Object.getOwnPropertyDescriptor(candidate, "jsxs");
    if (
      jsxDesc &&
      jsxsDesc &&
      (jsxDesc.writable || jsxDesc.configurable) &&
      (jsxsDesc.writable || jsxsDesc.configurable)
    ) {
      return candidate;
    }
  }
  return null;
}

function isExplorerRowTestId(testID: unknown): testID is string {
  return (
    typeof testID === "string" &&
    (testID.startsWith("file-explorer-row-") || testID.startsWith("file-filter-row-"))
  );
}

function hasComposerAutocompleteBindingShape(props: Record<string, unknown>): boolean {
  const text = asRecord(props.text);
  const cursor = asRecord(props.cursor);
  const recall = asRecord(props.recall);
  const configuration = asRecord(props.configuration);
  return Boolean(
    text &&
      typeof text.subscribe === "function" &&
      typeof text.getSnapshot === "function" &&
      cursor &&
      typeof cursor.subscribe === "function" &&
      typeof cursor.getState === "function" &&
      recall &&
      typeof recall.isShowing === "function" &&
      configuration &&
      typeof configuration.setUserInput === "function" &&
      "inputRef" in props &&
      typeof props.show === "boolean",
  );
}

function isComposerAutocompleteBindingProps(props: Record<string, unknown>): boolean {
  // In Paseo >=0.23.0, outer ComposerAutocompleteBinding passes targetKey+needed to Inner; wrap Inner only.
  if ("targetKey" in props && "needed" in props) return false;
  return hasComposerAutocompleteBindingShape(props);
}

function findAutocompleteBindingPropsInChildren(children: unknown): Record<string, unknown> | null {
  if (!Array.isArray(children)) return null;
  for (const child of children) {
    if (!isValidElement(child)) continue;
    const childProps = asRecord(child.props);
    if (childProps && hasComposerAutocompleteBindingShape(childProps)) {
      return childProps;
    }
  }
  return null;
}

function isAutocompleteAnchorProps(props: Record<string, unknown>): boolean {
  return findAutocompleteBindingPropsInChildren(props.children) !== null;
}

function isComposerAutocompleteProps(props: Record<string, unknown>): boolean {
  return Boolean(
    typeof props.visible === "boolean" &&
      Array.isArray(props.options) &&
      typeof props.selectedIndex === "number" &&
      typeof props.onSelect === "function" &&
      "status" in props,
  );
}

const COMPOSER_INPUT_SELECTOR = "[data-composer-input], [data-prompt-editor]";
const ATTACHLY_WRAPPED_PROMPT_LANGUAGE = Symbol.for("attachly.promptLanguage.v1");

interface PaseoPromptTokenLike {
  kind: "file" | "command" | "skill";
  start: number;
  end: number;
  label: string;
  title: string;
}

interface PaseoCompiledGrammarLike {
  read(source: string, phase: "editing" | "sent"): readonly PaseoPromptTokenLike[];
}

function wrapPromptLanguageWithAttachlyPills(
  basePrompt: unknown,
  pillLookup: ReadonlyMap<string, PillDescriptor>,
  options: {
    getActiveMention?: () => MentionRange | null;
    getPrevSource?: () => string | undefined;
    getSuppressedMentionStart?: () => number | null;
    placedPillsRef?: { current: Set<string> };
    fallbackQuotedMentions?: boolean;
  },
): unknown {
  if (!basePrompt || typeof basePrompt !== "object" || pillLookup.size === 0) {
    return basePrompt;
  }
  const rec = basePrompt as Record<symbol, unknown>;
  if (rec[ATTACHLY_WRAPPED_PROMPT_LANGUAGE]) {
    return basePrompt;
  }
  const grammarSym = Object.getOwnPropertySymbols(basePrompt).find((sym) => {
    const val = rec[sym];
    return Boolean(val && typeof val === "object" && typeof (val as PaseoCompiledGrammarLike).read === "function");
  });
  if (!grammarSym) {
    return basePrompt;
  }
  const origGrammar = rec[grammarSym] as PaseoCompiledGrammarLike;
  return {
    [ATTACHLY_WRAPPED_PROMPT_LANGUAGE]: true,
    [grammarSym]: {
      read(source: string, phase: "editing" | "sent"): readonly PaseoPromptTokenLike[] {
        const baseTokens = origGrammar.read(source, phase);
        const editingActiveMention =
          phase === "editing"
            ? resolveEditingActiveMention({
                source,
                activeMention: options.getActiveMention?.() ?? null,
                prevSource: options.getPrevSource?.(),
                suppressedStart: options.getSuppressedMentionStart?.() ?? null,
              })
            : null;
        const placed = options.placedPillsRef?.current;
        const allRanges = findPillRanges(source, pillLookup, {
          fallbackQuotedMentions: options.fallbackQuotedMentions,
        });
        const ranges = editingActiveMention
          ? allRanges.filter(
              (range) =>
                !(range.start < editingActiveMention.end && editingActiveMention.start < range.end) ||
                Boolean(placed?.has(`${range.start}:${range.rawToken}`)),
            )
          : allRanges;
        if (placed && phase === "editing") {
          placed.clear();
          for (const range of ranges) {
            placed.add(`${range.start}:${range.rawToken}`);
          }
        }
        if (ranges.length === 0) return baseTokens;
        const attachlyTokens: PaseoPromptTokenLike[] = ranges.map((range) => ({
          kind: "file",
          start: range.start,
          end: range.end,
          label: range.displayLabel,
          title: range.tooltip ?? range.displayLabel,
        }));
        const nonOverlappingBase = baseTokens.filter(
          (bt) => !attachlyTokens.some((at) => at.start < bt.end && bt.start < at.end),
        );
        return [...attachlyTokens, ...nonOverlappingBase].sort((a, b) => a.start - b.start);
      },
    },
  };
}

function isFileExplorerPaneContentProps(props: Record<string, unknown>): boolean {
  // Paseo <=0.22.x FileExplorerPaneContent
  if (
    typeof props.serverId === "string" &&
    typeof props.workspaceRoot === "string" &&
    typeof props.filterStateKey === "string" &&
    typeof props.renderTreeRow === "function" &&
    typeof props.renderMatch === "function"
  ) {
    return true;
  }
  // Paseo >=0.23.0 FileExplorerPane({ workspace, workspaceRoot, onOpenFile, onAddToChat })
  const ws = asRecord(props.workspace);
  return Boolean(
    ws &&
      typeof ws.serverId === "string" &&
      typeof props.workspaceRoot === "string" &&
      (typeof props.onOpenFile === "function" || typeof props.onAddToChat === "function") &&
      !("onEntryPress" in props) &&
      !("onOpenWorkspaceFile" in props),
  );
}

function isWorkspaceFileDraggableProps(props: Record<string, unknown>): boolean {
  if (Platform.OS !== "web") return false;
  return Boolean(
    props.disabled === true &&
      typeof props.serverId === "string" &&
      "workspaceId" in props &&
      typeof props.path === "string" &&
      "children" in props &&
      !("onEntryPress" in props) &&
      !("onDrop" in props) &&
      !("onContextMenu" in props),
  );
}

function isWebPromptEditorProps(props: Record<string, unknown>): boolean {
  if (Platform.OS !== "web") return false;
  return Boolean(
    typeof props.initialText === "string" &&
      typeof props.resetKey === "string" &&
      typeof props.documentKey === "string" &&
      typeof props.onChangeText === "function" &&
      "prompt" in props &&
      props.prompt !== null &&
      typeof props.prompt === "object" &&
      !("appearance" in props) &&
      !(props.prompt as Record<symbol, unknown>)[ATTACHLY_WRAPPED_PROMPT_LANGUAGE],
  );
}

function isWebPromptTextProps(props: Record<string, unknown>): boolean {
  if (Platform.OS !== "web") return false;
  return Boolean(
    typeof props.source === "string" &&
      props.prompt !== null &&
      typeof props.prompt === "object" &&
      !("initialText" in props) &&
      !("appearance" in props) &&
      !("showsSourceRuns" in props) &&
      !(props.prompt as Record<symbol, unknown>)[ATTACHLY_WRAPPED_PROMPT_LANGUAGE],
  );
}

function isPromptTokenPillProps(props: Record<string, unknown>): boolean {
  const pill = asRecord(props.pill);
  if (
    !pill ||
    pill.kind !== "file" ||
    typeof pill.label !== "string" ||
    typeof pill.source !== "string"
  ) {
    return false;
  }
  const hasIcon = pill.icon !== null && pill.icon !== undefined;
  const needsAtPrefix = pill.source.startsWith("@") && !pill.label.startsWith("@");
  return hasIcon || needsAtPrefix;
}

function isMobileAttachmentMenuSheetProps(props: Record<string, unknown>): boolean {
  return (
    props.testID === "message-input-attachment-menu" &&
    typeof props.sheetTitle === "string" &&
    props.sheetTitle.length > 0
  );
}

function isMobilePasteImageMenuItemProps(props: Record<string, unknown>): boolean {
  return Platform.OS !== "web" && props.testID === "message-input-attachment-menu-item-paste-image";
}

function isDirectoryTreeRowItemProps(props: Record<string, unknown>): boolean {
  const entry = asRecord(props.entry);
  return Boolean(
    entry &&
      entry.kind === "directory" &&
      typeof entry.path === "string" &&
      typeof props.onCopyPath === "function" &&
      typeof props.onCopyRelativePath === "function" &&
      typeof props.onEntryPress === "function",
  );
}

function isExplorerRowTriggerProps(props: Record<string, unknown>): boolean {
  return Boolean(
    isExplorerRowTestId(props.testID) &&
      typeof props.onContextMenu === "function" &&
      typeof props.onPress === "function" &&
      !props.testID.endsWith("-context-menu"),
  );
}

function isExplorerContextMenuContentProps(props: Record<string, unknown>): boolean {
  return Boolean(
    isExplorerRowTestId(props.testID) &&
      props.testID.endsWith("-context-menu") &&
      "children" in props,
  );
}

function isExplorerReferenceMenuItemProps(props: Record<string, unknown>): boolean {
  if (
    !isExplorerRowTestId(props.testID) ||
    typeof props.onSelect !== "function" ||
    !("leading" in props)
  ) {
    return false;
  }
  const testID = props.testID;
  return REFERENCE_ACTION_ORDER.some((key) => testID.endsWith(`-${key}`));
}

function isCompactAttachmentsProps(props: Record<string, unknown>): boolean {
  return Boolean(
    Array.isArray(props.entries) &&
      !("lineRef" in props) &&
      !("onOpen" in props) &&
      ("listPlacement" in props || "availableWidth" in props || "room" in props),
  );
}

function isAttachmentLabelProps(props: Record<string, unknown>): boolean {
  return Boolean(
    "icon" in props &&
      typeof props.title === "string" &&
      typeof props.subtitle === "string" &&
      !("onSelect" in props) &&
      !("children" in props),
  );
}

function isAttachlyLocalPluginTileProps(props: Record<string, unknown>): boolean {
  if (props.name !== "Attachly" || props.icon) return false;
  if (props.size !== undefined && props.size !== "lg" && props.size !== "md") return false;
  for (const key of Object.keys(props)) {
    if (key !== "name" && key !== "size" && key !== "icon" && key !== "key") return false;
  }
  return true;
}

function isWorkspaceTabDragScopeProps(props: Record<string, unknown>): boolean {
  if (Platform.OS !== "web") return false;
  return Boolean(
    typeof props.allowCrossPane === "boolean" &&
      Array.isArray(props.uiTabs) &&
      typeof props.onSplitPane === "function" &&
      typeof props.onReorderTabsInPane === "function" &&
      typeof props.onMoveTabToPane === "function",
  );
}

function isSplitDropZoneProps(props: Record<string, unknown>): boolean {
  if (Platform.OS !== "web") return false;
  // Paseo v0.22.x SplitDropZone({ paneId, active, preview })
  if (
    typeof props.paneId === "string" &&
    typeof props.active === "boolean" &&
    "preview" in props &&
    !("children" in props)
  ) {
    return true;
  }
  // Paseo v0.23+ SplitDropZone inner DropZone({ id: "split-pane-drop:...", testID: "split-drop-zone-..." })
  return Boolean(
    typeof props.testID === "string" &&
      props.testID.startsWith("split-drop-zone-") &&
      typeof props.onDrop === "function" &&
      typeof props.accepts === "function",
  );
}

function isComposerRichTextInputProps(props: Record<string, unknown>): boolean {
  const dataSet = asRecord(props.dataSet);
  const hasComposerDataSet = Boolean(dataSet && "composerInput" in dataSet);
  if (Platform.OS === "web" && !hasComposerDataSet) return false;
  if (Platform.OS !== "web" && !hasComposerDataSet && props.multiline !== true) return false;
  return Boolean(
    typeof props.placeholderTextColor === "string" &&
      "initialValue" in props &&
      typeof props.onChangeText === "function",
  );
}

function isUserMessageProps(props: Record<string, unknown>): boolean {
  return Boolean(
    typeof props.itemId === "string" &&
      typeof props.message === "string" &&
      typeof props.timestamp === "number" &&
      ("images" in props || "attachments" in props || "isPending" in props) &&
      !("textSource" in props),
  );
}

function isUserMessageTextProps(props: Record<string, unknown>): boolean {
  return Boolean(
    asRecord(props.dataSet)?.messageText === "true" &&
      props.selectable === true &&
      (typeof props.children === "string" || Array.isArray(props.children)),
  );
}

function isNativeInteractiveComposerProps(props: Record<string, unknown>): boolean {
  if (Platform.OS === "web") return false;
  const textSource = asRecord(props.textSource);
  return Boolean(
    typeof props.agentId === "string" &&
      typeof props.serverId === "string" &&
      Array.isArray(props.attachments) &&
      typeof props.onChangeAttachments === "function" &&
      typeof props.onChangeText === "function" &&
      textSource &&
      typeof textSource.subscribe === "function" &&
      typeof textSource.getSnapshot === "function" &&
      props.readOnly !== true &&
      props.inputMode !== "readOnly" &&
      props.inputMode !== "terminal",
  );
}

function isNativeAssistantMessageContainerProps(props: Record<string, unknown>): boolean {
  return Platform.OS !== "web" && props.testID === "assistant-message" && "children" in props;
}

function isNativeEnrichedMarkdownProps(props: Record<string, unknown>): boolean {
  return Boolean(
    Platform.OS !== "web" &&
      typeof props.markdown === "string" &&
      props.selectable === true &&
      "md4cFlags" in props &&
      ("markdownStyle" in props || "uniProps" in props) &&
      !("onContextMenuItemPress" in props),
  );
}

function isNativePluginTimelineItemProps(props: Record<string, unknown>): boolean {
  if (Platform.OS === "web") return false;
  const item = asRecord(props.item);
  return Boolean(
    typeof props.agentId === "string" &&
      typeof props.serverId === "string" &&
      item &&
      typeof item.pluginId === "string" &&
      typeof item.itemKind === "string",
  );
}

function isNativeCleanlyMarkdownTextProps(props: Record<string, unknown>): boolean {
  if (Platform.OS === "web") return false;
  const theme = asRecord(props.theme);
  // Require `compact` so only block-level MarkdownText (Callout/Text/Draft) upgrades, never InlineMarkdown inside <Text>.
  return Boolean(
    typeof props.text === "string" &&
      "compact" in props &&
      theme &&
      asRecord(theme.colors) !== null &&
      !("markdown" in props) &&
      !("children" in props) &&
      !("item" in props),
  );
}

function isNativePluginTextCandidate(props: Record<string, unknown>): boolean {
  if ("dataSet" in props || "selectable" in props) return false;
  const style = asRecord(props.style);
  return Boolean(style && typeof style.color === "string" && typeof style.fontSize === "number");
}

function extractServerIdFromChildren(children: unknown): string | undefined {
  if (!children) return undefined;
  const list = Array.isArray(children) ? children : [children];
  for (const child of list) {
    if (!isValidElement(child)) continue;
    const childProps = asRecord(child.props);
    if (typeof childProps?.serverId === "string" && childProps.serverId.length > 0) {
      return childProps.serverId;
    }
  }
  return undefined;
}

function isAssistantFileLinkResolverProviderProps(props: Record<string, unknown>): boolean {
  if (Platform.OS !== "web") return false;
  return Boolean(
    typeof props.serverId === "string" &&
      "workspaceRoot" in props &&
      "onOpenWorkspaceFile" in props &&
      "workspace" in props &&
      "children" in props,
  );
}

function isMarkdownLinkProps(props: Record<string, unknown>): boolean {
  if (Platform.OS !== "web") return false;
  const link = asRecord(props.link);
  const anchorProps = asRecord(props.anchorProps);
  return Boolean(
    link &&
      typeof link.url === "string" &&
      anchorProps &&
      "children" in props &&
      !("onSelect" in props),
  );
}

function isMarkdownLinkTooltipContentProps(props: Record<string, unknown>): boolean {
  if (Platform.OS !== "web") return false;
  if (props.side !== "top" || props.align !== "start" || props.maxWidth !== 520) return false;
  if (!isValidElement(props.children)) return false;
  const childProps = asRecord(props.children.props);
  return Boolean(childProps && typeof childProps.destination === "string" && "title" in childProps);
}

function readReactFiberFromElement(node: unknown): ReactFiberLike | null {
  let cur = node as WebElementLike | null | undefined;
  for (let depth = 0; cur && typeof cur === "object" && depth < 6; depth += 1) {
    const rec = cur as unknown as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if (key.startsWith("__reactFiber$") || key.startsWith("__reactInternalInstance$")) {
        const fiber = rec[key];
        if (fiber && typeof fiber === "object") return fiber as ReactFiberLike;
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

function resolveWorkspaceFromNearestComposer(
  startElement: unknown,
): { serverId: string; workspaceId: string } | null {
  let cur = startElement as WebElementLike | null | undefined;
  for (let depth = 0; cur && depth < 40; depth += 1) {
    const input = cur.querySelector?.(COMPOSER_INPUT_SELECTOR);
    if (input) {
      const resolved = extractComposerFromFiber(readReactFiberFromElement(input));
      if (resolved?.serverId && resolved.workspaceId) {
        return { serverId: resolved.serverId, workspaceId: resolved.workspaceId };
      }
    }
    cur = cur.parentElement;
  }
  return null;
}

function mergeRecoveredTextAttachments(
  propAttachments: readonly unknown[],
  recovered: readonly unknown[],
): unknown[] {
  if (recovered.length === 0) return [...propAttachments];
  if (propAttachments.length === 0) return [...recovered];
  const existingTexts = new Set<string>();
  for (const att of propAttachments) {
    const rec = asRecord(att);
    if (rec?.type === "text" && typeof rec.text === "string") {
      existingTexts.add(rec.text.trim());
    }
  }
  const merged = [...propAttachments];
  for (const att of recovered) {
    const rec = asRecord(att);
    const key = rec?.type === "text" && typeof rec.text === "string" ? rec.text.trim() : "";
    if (key && existingTexts.has(key)) continue;
    if (key) existingTexts.add(key);
    merged.push(att);
  }
  return merged;
}

function iconNameForPathRef(kind: PathReferenceKind): string {
  if (kind === "app") return "AppWindow";
  if (kind === "folder") return "Folder";
  return "File";
}

function typeLabelForPathRef(kind: PathReferenceKind): string {
  if (kind === "app") return "App";
  if (kind === "folder") return "Folder";
  return "Path";
}

function iconNameForPaseoTabRef(ref: ParsedPaseoTabRef): string {
  switch (ref.kind) {
    case "agent":
      return "Bot";
    case "terminal":
      return "Terminal";
    case "browser":
      return "Globe";
    case "workspace":
      return "FolderGit2";
    case "commit":
      return "GitCommitHorizontal";
  }
}

function describeCustomTextAttachment(wire: Record<string, unknown>): CustomTextAttachmentDisplayInfo | null {
  if (wire.type !== "text" || typeof wire.text !== "string") return null;
  const pathRef = parsePathReferenceText(wire.text);
  if (pathRef) {
    return {
      type: typeLabelForPathRef(pathRef.kind),
      subtitle: pathRef.path,
      iconName: iconNameForPathRef(pathRef.kind),
    };
  }
  const tabRef = parsePaseoTabReferenceText(wire.text);
  if (tabRef) {
    return {
      type: formatPaseoTabKindLabel(tabRef.kind),
      subtitle: formatPaseoTabSubtitle(tabRef),
      iconName: iconNameForPaseoTabRef(tabRef),
    };
  }
  return null;
}

function registerQuotesFromAttachments(attachments: readonly unknown[]): void {
  for (const item of attachments) {
    const rec = asRecord(item);
    if (!rec) continue;
    const wire = rec.kind === "agent_attachment" ? asRecord(rec.attachment) : rec;
    if (!wire || wire.type !== "text" || typeof wire.text !== "string") continue;
    const parsed = parseMessageQuoteText(wire.text);
    if (!parsed) continue;
    const title = typeof wire.title === "string" ? wire.title.trim() : "";
    if (!title) continue;
    registerQuotedMessage({
      title,
      source: parsed.source,
      preview: parsed.body,
    });
  }
}

function findFolderMenuAnchorKey(children: unknown): string | null {
  const keys = new Set<string>();
  const visit = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (isValidElement(node) && typeof node.key === "string") {
      // React prefixes fragment keys with `.$` only inside Children.toArray; direct JSX keys are plain.
      keys.add(node.key);
    }
  };
  visit(children);
  if (keys.has("add-to-chat")) {
    return null;
  }
  let anchor: string | null = null;
  for (const candidate of REFERENCE_ACTION_ORDER) {
    if (keys.has(candidate)) {
      anchor = candidate;
    }
  }
  return anchor;
}

function clearDescendantNonDraggable(root: WebElementLike): void {
  const blocked = root.querySelectorAll('[draggable="false"]');
  for (let i = 0; i < blocked.length; i += 1) {
    blocked[i]?.removeAttribute("draggable");
  }
}

function buildComposerDisplayMaps(rawAttachments: readonly unknown[]): {
  restoredWorkspaceByTitle: Map<string, RestoredWorkspaceDisplayInfo>;
  customAttachmentByTitle: Map<string, CustomTextAttachmentDisplayInfo>;
} {
  const wsMap = new Map<string, RestoredWorkspaceDisplayInfo>();
  const customMap = new Map<string, CustomTextAttachmentDisplayInfo>();
  for (const att of rawAttachments) {
    const rec = asRecord(att);
    if (!rec || rec.kind !== "agent_attachment") continue;
    const wire = asRecord(rec.attachment);
    if (!wire) continue;
    const title = typeof wire.title === "string" ? wire.title.trim() : "";
    if (!title) continue;
    const customInfo = describeCustomTextAttachment(wire);
    if (customInfo) {
      customMap.set(title, customInfo);
      continue;
    }
    const parsedWs = parseWorkspaceFileWireAttachment(wire);
    if (!parsedWs) continue;
    const isFolder =
      parsedWs.startLine === undefined &&
      (isAttachedFolder(parsedWs.path) || parsedWs.path.endsWith("/"));
    wsMap.set(title, { path: parsedWs.path, subtitle: parsedWs.subtitle, isFolder });
  }
  return { restoredWorkspaceByTitle: wsMap, customAttachmentByTitle: customMap };
}

function createWrappers(origJsx: JsxFn, origJsxs: JsxFn) {
  const renderOrig = (type: unknown, props: Record<string, unknown>, key?: unknown) =>
    Array.isArray(props.children) ? origJsxs(type, props, key) : origJsx(type, props, key);

  /**
   * Paseo >=0.23.0 sibling bridge: AutocompleteAnchor wraps MessageInput and ComposerAutocompleteBinding
   * as siblings, so share attachments + pill lookup + live textSource across both subtrees here.
   */
  function AttachlyAnchorBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      children?: ReactNode;
      [key: string]: unknown;
    };

    const bindingProps = findAutocompleteBindingPropsInChildren(rest.children) as {
      text: ComposerTextSource;
      cursor: CursorStoreLike;
      recall: RecallLike;
      show: boolean;
    } | null;

    const text = bindingProps?.text;
    const cursor = bindingProps?.cursor;
    const recall = bindingProps?.recall;
    const show = bindingProps?.show ?? false;

    const lastInsertedPillEndRef = useRef<number | null>(null);
    const suppressedMentionStartRef = useRef<number | null>(null);
    const placedPillsRef = useRef<Set<string>>(new Set());
    const userInputRef = useRef<string>("");
    const noopSubscribe = useCallback(() => () => {}, []);
    const emptyText = useCallback(() => "", []);
    const zeroCursor = useCallback(() => 0, []);

    const userInput = useSyncExternalStore(
      text ? text.subscribe : noopSubscribe,
      text ? text.getSnapshot : emptyText,
      text ? text.getSnapshot : emptyText,
    );
    userInputRef.current = userInput;
    const cursorIndex = useSyncExternalStore(
      cursor ? cursor.subscribe : noopSubscribe,
      cursor ? cursor.getState : zeroCursor,
      cursor ? cursor.getState : zeroCursor,
    );
    const folderVersion = useSyncExternalStore(
      subscribeFolderRegistry,
      getFolderRegistryVersion,
      getFolderRegistryVersion,
    );

    const rawAttachments = extractComposerAttachments(rest.children);
    useEffect(() => {
      if (rawAttachments.length > 0) {
        registerQuotesFromAttachments(rawAttachments);
      }
    }, [rawAttachments]);

    const clampedCursor = Math.min(cursorIndex, userInput.length);
    const isShown = show && !(recall?.isShowing(userInput) ?? false);
    const activeMention = useMemo(
      () => (isShown ? findActiveAtMention(userInput, clampedCursor) : null),
      [clampedCursor, isShown, userInput],
    );
    if (
      suppressedMentionStartRef.current !== null &&
      (!activeMention || activeMention.start !== suppressedMentionStartRef.current)
    ) {
      suppressedMentionStartRef.current = null;
    }

    const mentionItems = useMemo(
      () => buildAttachmentMentionItems(rawAttachments, getAttachedFolderPaths()),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [rawAttachments, folderVersion],
    );
    const pillLookup = useMemo(() => buildComposerPillLookup(mentionItems), [mentionItems]);

    const { restoredWorkspaceByTitle, customAttachmentByTitle } = useMemo(
      () =>
        folderVersion < 0
          ? {
              restoredWorkspaceByTitle: new Map<string, RestoredWorkspaceDisplayInfo>(),
              customAttachmentByTitle: new Map<string, CustomTextAttachmentDisplayInfo>(),
            }
          : buildComposerDisplayMaps(rawAttachments),
      [folderVersion, rawAttachments],
    );

    const editorCtx = useMemo<ComposerEditorContextValue>(
      () => ({
        pillLookup,
        activeMention,
        lastInsertedPillEndRef,
        suppressedMentionStartRef,
        placedPillsRef,
        userInputRef,
        restoredWorkspaceByTitle,
        customAttachmentByTitle,
        ...(text ? { textSource: text } : {}),
      }),
      [activeMention, customAttachmentByTitle, pillLookup, restoredWorkspaceByTitle, text],
    );

    const anchorCtx = useMemo<AnchorAttachmentsContextValue>(
      () => ({ rawAttachments, lastInsertedPillEndRef, suppressedMentionStartRef, placedPillsRef }),
      [rawAttachments],
    );

    return origJsx(AttachlyAnchorAttachmentsCtx.Provider, {
      value: anchorCtx,
      children: origJsx(AttachlyComposerEditorCtx.Provider, {
        value: editorCtx,
        children: renderOrig(OrigType, rest),
      }),
    });
  }

  function AttachlyAutocompleteBinding(rawProps: Record<string, unknown>) {
    const {
      __attachlyOrigType: OrigType,
      ref: outerRef,
      ...rest
    } = rawProps as {
      __attachlyOrigType: unknown;
      ref?: Ref<ComposerAutocompleteHandle | null>;
      text: ComposerTextSource;
      cursor: CursorStoreLike;
      recall: RecallLike;
      configuration: {
        setUserInput: (next: string) => void;
        serverId?: string;
        agentId?: string;
        draft?: unknown;
      };
      inputRef: { current: MessageInputRefLike | null };
      show: boolean;
      children?: ReactNode;
      [key: string]: unknown;
    };

    const { text, cursor, recall, configuration, inputRef, show, children } = rest;
    const anchorCtx = useContext(AttachlyAnchorAttachmentsCtx);
    const innerRef = useRef<ComposerAutocompleteHandle | null>(null);
    const localLastInsertedPillEndRef = useRef<number | null>(null);
    const localSuppressedMentionStartRef = useRef<number | null>(null);
    const localPlacedPillsRef = useRef<Set<string>>(new Set());
    const userInputRef = useRef<string>("");
    const lastInsertedPillEndRef = anchorCtx?.lastInsertedPillEndRef ?? localLastInsertedPillEndRef;
    const suppressedMentionStartRef =
      anchorCtx?.suppressedMentionStartRef ?? localSuppressedMentionStartRef;
    const placedPillsRef = anchorCtx?.placedPillsRef ?? localPlacedPillsRef;

    const userInput = useSyncExternalStore(text.subscribe, text.getSnapshot, text.getSnapshot);
    userInputRef.current = userInput;
    const cursorIndex = useSyncExternalStore(cursor.subscribe, cursor.getState, cursor.getState);
    const folderVersion = useSyncExternalStore(
      subscribeFolderRegistry,
      getFolderRegistryVersion,
      getFolderRegistryVersion,
    );

    const clampedCursor = Math.min(cursorIndex, userInput.length);
    const isShown = show && !recall.isShowing(userInput);
    const rawActiveMention = useMemo(
      () => (isShown ? findActiveAtMention(userInput, clampedCursor) : null),
      [clampedCursor, isShown, userInput],
    );
    // On native mobile, tapping the outer right edge of an already-placed solid pill places the
    // caret at pill.end without reopening autocomplete or un-pillifying the block.
    const activeMention = useMemo(() => {
      if (!rawActiveMention) return null;
      if (Platform.OS !== "web") {
        const token = userInput.slice(rawActiveMention.start, rawActiveMention.end);
        if (placedPillsRef.current.has(`${rawActiveMention.start}:${token}`)) {
          return null;
        }
      }
      return rawActiveMention;
    }, [placedPillsRef, rawActiveMention, userInput]);

    const rawAttachments = anchorCtx?.rawAttachments ?? extractComposerAttachments(children);
    useEffect(() => {
      if (rawAttachments.length > 0) {
        registerQuotesFromAttachments(rawAttachments);
      }
    }, [rawAttachments]);

    const mentionItems = useMemo(
      () => buildAttachmentMentionItems(rawAttachments, getAttachedFolderPaths()),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [rawAttachments, folderVersion],
    );
    const pillLookup = useMemo(() => buildComposerPillLookup(mentionItems), [mentionItems]);

    const draftRec = asRecord(configuration.draft);
    const draftScope =
      typeof draftRec?.id === "string"
        ? draftRec.id
        : typeof configuration.draft === "string"
          ? configuration.draft
          : "";
    const composerScopeKey = `${configuration.serverId ?? ""}:${configuration.agentId ?? ""}:${draftScope}`;

    const prevAttachmentSnapshotRef = useRef<{
      scopeKey: string;
      rawAttachments: readonly unknown[];
      mentionItems: readonly AttachmentMentionItem[];
    } | null>(null);

    // Synchronously strip inline tag pills when their attachment is deleted (before paint, zero flicker).
    useLayoutEffect(() => {
      const prev = prevAttachmentSnapshotRef.current;
      prevAttachmentSnapshotRef.current = {
        scopeKey: composerScopeKey,
        rawAttachments,
        mentionItems,
      };
      if (!prev || prev.scopeKey !== composerScopeKey || prev.mentionItems.length === 0) {
        return;
      }
      if (prev.rawAttachments === rawAttachments) {
        return;
      }

      const diff = diffAttachmentMentions({
        prevAttachments: prev.rawAttachments,
        prevItems: prev.mentionItems,
        nextAttachments: rawAttachments,
        nextItems: mentionItems,
      });
      if (diff.removedTokens.size === 0 && diff.renamedTokens.size === 0) {
        return;
      }

      const live = inputRef?.current?.getInputSnapshot?.() ?? {
        text: text.getSnapshot(),
        selection: { start: cursor.getState(), end: cursor.getState() },
      };
      if (!live.text) {
        return;
      }

      const result = applyAttachmentRemovalToText({
        text: live.text,
        selection: live.selection,
        prevItems: prev.mentionItems,
        removedTokens: diff.removedTokens,
        renamedTokens: diff.renamedTokens,
      });
      if (!result.changed) {
        return;
      }

      lastInsertedPillEndRef.current = null;
      if (typeof inputRef?.current?.replaceText === "function") {
        inputRef.current.replaceText(result.text, result.selection);
      } else {
        configuration.setUserInput(result.text);
      }
    }, [composerScopeKey, configuration, cursor, inputRef, mentionItems, rawAttachments, text]);

    const options = useMemo(
      () => (activeMention ? filterAttachmentMentionItems(mentionItems, activeMention.query) : []),
      [activeMention, mentionItems],
    );

    const mentionKey = activeMention ? `${activeMention.start}:${activeMention.query}` : null;
    const [dismissedKey, setDismissedKey] = useState<string | null>(null);
    const [choice, setChoice] = useState<{ index: number; key: string } | null>(null);

    useEffect(() => {
      if (dismissedKey !== null && dismissedKey !== mentionKey) {
        setDismissedKey(null);
      }
    }, [dismissedKey, mentionKey]);

    useEffect(() => {
      setChoice(null);
    }, [mentionKey, options.length]);

    const isDismissed = mentionKey !== null && dismissedKey === mentionKey;
    const shouldShowEmpty =
      activeMention !== null &&
      !isDismissed &&
      options.length === 0 &&
      (mentionItems.length > 0 || activeMention.query.length === 0);
    const ourVisible = activeMention !== null && !isDismissed && (options.length > 0 || shouldShowEmpty);

    const selectedIndex =
      options.length === 0
        ? -1
        : choice && choice.key === mentionKey && choice.index >= 0 && choice.index < options.length
          ? choice.index
          : options.length - 1;

    const status = shouldShowEmpty
      ? {
          kind: "empty" as const,
          message:
            mentionItems.length === 0 ? "No files attached yet" : "No matching attached file",
        }
      : null;

    // Mask `@` text to empty string for Paseo's native hook so directory autocomplete never runs,
    // while leaving `/` slash commands completely untouched.
    const maskedText = useMemo<ComposerTextSource>(
      () => ({
        subscribe(listener) {
          const stopText = text.subscribe(listener);
          const stopCursor = cursor.subscribe(listener);
          return () => {
            stopText();
            stopCursor();
          };
        },
        getSnapshot() {
          const raw = text.getSnapshot();
          const pos = Math.min(cursor.getState(), raw.length);
          if (findActiveAtMention(raw, pos) !== null) {
            return "";
          }
          return raw;
        },
      }),
      [cursor, text],
    );

    const applySelection = useCallback(
      (optionId: string, snapshot?: InputSnapshot) => {
        const picked = options.find((item) => item.id === optionId);
        if (!picked) return;
        const live =
          snapshot ??
          inputRef?.current?.getInputSnapshot?.() ?? {
            text: userInput,
            selection: { start: clampedCursor, end: clampedCursor },
          };
        const liveMention = findActiveAtMention(live.text, live.selection.start) ?? activeMention;
        if (!liveMention) return;

        const replaced = applyAttachmentTagReplacement({
          text: live.text,
          mention: liveMention,
          // Omit surrounding quotes on native mobile so pills match Mac's quote-free display.
          insertToken:
            Platform.OS === "web" ? picked.insertToken : stripQuotesFromAtToken(picked.insertToken),
        });
        lastInsertedPillEndRef.current = replaced.cursor;
        // Mark this mention completed before synchronous TipTap retokenize runs inside replaceText.
        suppressedMentionStartRef.current = liveMention.start;
        if (typeof inputRef?.current?.replaceText === "function") {
          inputRef.current.replaceText(replaced.text, {
            start: replaced.cursor,
            end: replaced.cursor,
          });
        } else {
          configuration.setUserInput(replaced.text);
        }
        inputRef?.current?.focus?.();
      },
      [
        activeMention,
        clampedCursor,
        configuration,
        inputRef,
        lastInsertedPillEndRef,
        options,
        suppressedMentionStartRef,
        userInput,
      ],
    );

    const handleSelect = useCallback(
      (option: { id: string }) => {
        applySelection(option.id);
      },
      [applySelection],
    );

    const handleKeyPress = useCallback(
      (event: ComposerKeyPressEvent): boolean => {
        if (ourVisible) {
          if (event.key === "Escape") {
            event.preventDefault();
            if (mentionKey !== null) setDismissedKey(mentionKey);
            return true;
          }
          if (options.length > 0) {
            if (event.key === "ArrowUp" || event.key === "ArrowDown") {
              event.preventDefault();
              const delta = event.key === "ArrowUp" ? -1 : 1;
              const nextIndex = (selectedIndex + delta + options.length) % options.length;
              if (mentionKey !== null) {
                setChoice({ index: nextIndex, key: mentionKey });
              }
              return true;
            }
            if ((event.key === "Enter" || event.key === "Tab") && !event.hasModifier) {
              const picked = options[selectedIndex];
              if (picked) {
                event.preventDefault();
                applySelection(picked.id, event.input);
                return true;
              }
            }
          }
        }
        if (
          Platform.OS === "web" &&
          event.key === "Backspace" &&
          !event.hasModifier &&
          pillLookup.size > 0
        ) {
          const live = event.input ?? inputRef?.current?.getInputSnapshot?.();
          if (live && live.selection.start === live.selection.end && live.selection.start > 0) {
            const allPills = findPillRanges(live.text, pillLookup);
            const pills = allPills.filter(
              (pill) =>
                !activeMention ||
                !(pill.start < activeMention.end && activeMention.start < pill.end) ||
                placedPillsRef.current.has(`${pill.start}:${pill.rawToken}`),
            );
            const deleted = computePillBackspaceDeletion({
              text: live.text,
              cursor: live.selection.start,
              pills,
              justInsertedEnd: lastInsertedPillEndRef.current,
            });
            if (deleted) {
              event.preventDefault();
              lastInsertedPillEndRef.current = null;
              placedPillsRef.current.clear();
              if (typeof inputRef?.current?.replaceText === "function") {
                inputRef.current.replaceText(deleted.text, {
                  start: deleted.cursor,
                  end: deleted.cursor,
                });
              } else {
                configuration.setUserInput(deleted.text);
              }
              return true;
            }
          }
        }
        return innerRef.current?.onKeyPress(event) ?? false;
      },
      [
        activeMention,
        applySelection,
        configuration,
        inputRef,
        lastInsertedPillEndRef,
        mentionKey,
        options,
        ourVisible,
        pillLookup,
        placedPillsRef,
        selectedIndex,
      ],
    );

    useImperativeHandle(
      outerRef,
      () => ({
        onKeyPress: handleKeyPress,
      }),
      [handleKeyPress],
    );

    const popoverOverride = useMemo<PopoverOverride | null>(() => {
      if (activeMention === null) return null;
      return {
        visible: ourVisible,
        options,
        selectedIndex,
        onSelect: handleSelect,
        status,
      };
    }, [activeMention, handleSelect, options, ourVisible, selectedIndex, status]);

    const { restoredWorkspaceByTitle, customAttachmentByTitle } = useMemo(
      () =>
        folderVersion < 0
          ? {
              restoredWorkspaceByTitle: new Map<string, RestoredWorkspaceDisplayInfo>(),
              customAttachmentByTitle: new Map<string, CustomTextAttachmentDisplayInfo>(),
            }
          : buildComposerDisplayMaps(rawAttachments),
      [folderVersion, rawAttachments],
    );

    const editorCtx = useMemo<ComposerEditorContextValue>(
      () => ({
        pillLookup,
        activeMention,
        lastInsertedPillEndRef,
        suppressedMentionStartRef,
        placedPillsRef,
        userInputRef,
        restoredWorkspaceByTitle,
        customAttachmentByTitle,
        textSource: text,
      }),
      [
        activeMention,
        customAttachmentByTitle,
        lastInsertedPillEndRef,
        pillLookup,
        placedPillsRef,
        restoredWorkspaceByTitle,
        suppressedMentionStartRef,
        text,
      ],
    );

    const innerEl = renderOrig(OrigType, {
      ...rest,
      ref: innerRef,
      text: maskedText,
    });

    const withPopover = origJsx(AttachlyPopoverCtx.Provider, {
      value: popoverOverride,
      children: innerEl,
    });
    if (anchorCtx) {
      return withPopover;
    }
    return origJsx(AttachlyComposerEditorCtx.Provider, {
      value: editorCtx,
      children: withPopover,
    });
  }

  function AttachlyRichComposerInputBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const editorCtx = useContext(AttachlyComposerEditorCtx);
    const insideNativeInput = useContext(AttachlyInsideNativeComposerInputCtx);
    if (!editorCtx || insideNativeInput) {
      return origJsx(OrigType, rest);
    }
    if (Platform.OS === "web") {
      return origJsx(AttachlyRichComposerInput, {
        ...rest,
        pillLookup: editorCtx.pillLookup,
        activeMention: editorCtx.activeMention,
        lastInsertedPillEndRef: editorCtx.lastInsertedPillEndRef,
      });
    }
    return origJsx(AttachlyInsideNativeComposerInputCtx.Provider, {
      value: true,
      children: origJsx(AttachlyNativeComposerInput, {
        ...rest,
        OrigType,
        origJsx,
        pillLookup: editorCtx.pillLookup,
        activeMention: editorCtx.activeMention,
        lastInsertedPillEndRef: editorCtx.lastInsertedPillEndRef,
        placedPillsRef: editorCtx.placedPillsRef,
        textSource: editorCtx.textSource,
      }),
    });
  }

  function AttachlyUserMessageBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      itemId?: string;
      agentId?: string;
      messageId?: string;
      message?: string;
      timestamp?: number;
      images?: readonly unknown[];
      attachments?: readonly unknown[];
      [key: string]: unknown;
    };
    const folderVersion = useSyncExternalStore(
      subscribeFolderRegistry,
      getFolderRegistryVersion,
      getFolderRegistryVersion,
    );
    const images = Array.isArray(rest.images) ? rest.images : [];
    const propAttachments = Array.isArray(rest.attachments) ? rest.attachments : [];
    const rawMessage = typeof rest.message === "string" ? rest.message : "";
    const agentId = typeof rest.agentId === "string" ? rest.agentId : undefined;
    const serverId = typeof rest.serverId === "string" ? rest.serverId : undefined;

    const lookupKey =
      (typeof rest.messageId === "string" && rest.messageId) ||
      (typeof rest.itemId === "string" && rest.itemId) ||
      null;

    useEffect(() => {
      if (propAttachments.length > 0) {
        registerQuotesFromAttachments(propAttachments);
      }
      if (agentId) {
        requestAgentMessageAttachments(agentId, lookupKey);
      }
    }, [agentId, lookupKey, propAttachments]);

    const recovered = useMemo(() => {
      if (folderVersion < 0) return null;
      const fromDb = lookupRecoveredUserMessage({
        agentId,
        itemId: rest.itemId,
        messageId: rest.messageId,
        timestamp: rest.timestamp,
        message: rawMessage,
      });
      if (fromDb && fromDb.attachments.length > 0) {
        return { cleanText: fromDb.cleanText, attachments: fromDb.attachments };
      }
      // Immediate synchronous fallback for already-flattened forked/imported messages.
      if (rawMessage) {
        const split = splitFlattenedPromptAttachments(rawMessage);
        if (split && split.attachments.length > 0) {
          return split;
        }
      }
      return null;
    }, [agentId, folderVersion, rawMessage, rest.itemId, rest.messageId, rest.timestamp]);

    const effectiveAttachments = useMemo(
      () =>
        recovered
          ? mergeRecoveredTextAttachments(propAttachments, recovered.attachments)
          : propAttachments,
      [propAttachments, recovered],
    );
    const effectiveMessage = recovered ? recovered.cleanText : rawMessage;
    const attachmentsChanged = effectiveAttachments.length > propAttachments.length;

    useEffect(() => {
      if (recovered && recovered.attachments.length > 0) {
        registerQuotesFromAttachments(recovered.attachments);
      }
    }, [recovered]);

    const { folderByTitle, quoteSourceByTitle, customAttachmentByTitle } = useMemo(() => {
      const folders = new Map<string, string>();
      const quotes = new Map<string, MessageQuoteSource>();
      const custom = new Map<string, CustomTextAttachmentDisplayInfo>();
      if (folderVersion < 0) {
        return { folderByTitle: folders, quoteSourceByTitle: quotes, customAttachmentByTitle: custom };
      }
      for (const att of effectiveAttachments) {
        const rec = asRecord(att);
        if (!rec) continue;
        const title = typeof rec.title === "string" ? rec.title.trim() : "";
        if (!title) continue;
        const customInfo = describeCustomTextAttachment(rec);
        if (customInfo) {
          custom.set(title, customInfo);
          continue;
        }
        const parsedWs = parseWorkspaceFileWireAttachment(rec);
        if (
          parsedWs &&
          parsedWs.startLine === undefined &&
          (isAttachedFolder(parsedWs.path) || parsedWs.path.endsWith("/"))
        ) {
          folders.set(title, parsedWs.path);
          continue;
        }
        if (rec.type === "text" && typeof rec.text === "string") {
          const parsedQuote = parseMessageQuoteText(rec.text);
          if (parsedQuote) {
            quotes.set(title, parsedQuote.source);
          }
        }
      }
      return { folderByTitle: folders, quoteSourceByTitle: quotes, customAttachmentByTitle: custom };
    }, [effectiveAttachments, folderVersion]);

    const pillLookup = useMemo(
      () => buildSentMessagePillLookup(images, effectiveAttachments, getAttachedFolderPaths()),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [images, effectiveAttachments, folderVersion],
    );

    const ctxValue = useMemo<UserMessageContextValue>(
      () => ({
        agentId,
        serverId,
        messageText: effectiveMessage,
        pillLookup,
        hasAttachments: images.length > 0 || effectiveAttachments.length > 0,
        folderByTitle,
        quoteSourceByTitle,
        customAttachmentByTitle,
      }),
      [
        agentId,
        customAttachmentByTitle,
        effectiveAttachments.length,
        effectiveMessage,
        folderByTitle,
        images.length,
        pillLookup,
        quoteSourceByTitle,
        serverId,
      ],
    );

    const nextProps =
      attachmentsChanged || effectiveMessage !== rawMessage
        ? { ...rest, message: effectiveMessage, attachments: effectiveAttachments }
        : rest;

    return origJsx(AttachlyUserMessageCtx.Provider, {
      value: ctxValue,
      children: renderOrig(OrigType, nextProps),
    });
  }

  function AttachlyUserMessageTextBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const msgCtx = useContext(AttachlyUserMessageCtx);
    const isWeb = Platform.OS === "web";
    if (!msgCtx) {
      return renderOrig(OrigType, rest);
    }

    if (!isWeb) {
      let plainText: string | null = null;
      if (typeof rest.children === "string") {
        plainText = rest.children;
      } else if (
        Array.isArray(rest.children) &&
        rest.children.every((part) => typeof part === "string")
      ) {
        plainText = rest.children.join("");
      }
      if (plainText === null) {
        return renderOrig(OrigType, rest);
      }
      const segments = segmentTextWithPills(plainText, msgCtx.pillLookup, {
        fallbackQuotedMentions: msgCtx.hasAttachments,
      });
      if (!segments.some((seg) => seg.kind === "pill")) {
        return renderOrig(OrigType, rest);
      }
      return origJsx(AttachlyNativeMessageText, {
        OrigType,
        origJsx,
        segments,
        passthroughProps: rest,
      });
    }

    const renderTextRun = (rawText: string, keyPrefix: string): { changed: boolean; nodes: ReactNode[] } => {
      const segments = segmentTextWithPills(rawText, msgCtx.pillLookup, {
        fallbackQuotedMentions: msgCtx.hasAttachments,
      });
      if (!segments.some((seg) => seg.kind === "pill")) {
        return { changed: false, nodes: [rawText] };
      }
      const nodes = segments.map((seg) => {
        if (seg.kind === "text") {
          return seg.text;
        }
        return origJsx(
          "span",
          {
            className: `attachly-pill attachly-message-pill attachly-pill--${seg.tone}`,
            "data-attachly-pill": "true",
            "data-tone": seg.tone,
            ...(seg.tooltip ? { title: seg.tooltip } : {}),
            children: seg.displayLabel,
          },
          `${keyPrefix}pill-${seg.start}`,
        ) as ReactNode;
      });
      return { changed: true, nodes };
    };

    if (typeof rest.children === "string") {
      const result = renderTextRun(rest.children, "");
      if (!result.changed) {
        return origJsx(OrigType, rest);
      }
      return renderOrig(OrigType, { ...rest, children: result.nodes });
    }

    if (Array.isArray(rest.children)) {
      let anyChanged = false;
      const nextChildren: unknown[] = [];
      for (let i = 0; i < rest.children.length; i += 1) {
        const part = rest.children[i];
        if (typeof part === "string") {
          const result = renderTextRun(part, `p${i}-`);
          if (result.changed) {
            anyChanged = true;
            nextChildren.push(...result.nodes);
          } else {
            nextChildren.push(part);
          }
        } else {
          nextChildren.push(part);
        }
      }
      if (!anyChanged) {
        return renderOrig(OrigType, rest);
      }
      return renderOrig(OrigType, { ...rest, children: nextChildren });
    }

    return renderOrig(OrigType, rest);
  }

  function AttachlyComposerObserverBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      agentId: string;
      serverId: string;
      isPaneFocused?: boolean;
      onChangeAttachments: OnChangeAttachmentsFn;
      [key: string]: unknown;
    };
    const alreadyInside = useContext(AttachlyInsideComposerObserverCtx);
    const agentId = rest.agentId;
    const serverId = rest.serverId;
    const isFocused = rest.isPaneFocused !== false;
    const onChangeAttachments = rest.onChangeAttachments;

    useEffect(() => {
      if (alreadyInside || !agentId || !serverId || typeof onChangeAttachments !== "function") {
        return;
      }
      return registerLiveComposer({
        agentId,
        serverId,
        isFocused,
        onChangeAttachments,
      });
    }, [agentId, alreadyInside, isFocused, onChangeAttachments, serverId]);

    if (alreadyInside) {
      return renderOrig(OrigType, rest);
    }
    return origJsx(AttachlyInsideComposerObserverCtx.Provider, {
      value: true,
      children: renderOrig(OrigType, rest),
    });
  }

  function AttachlyAssistantMessageBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const serverId = extractServerIdFromChildren(rest.children);
    const ctxValue = useMemo<AssistantMessageContextValue>(() => ({ serverId }), [serverId]);
    return origJsx(AttachlyAssistantMessageCtx.Provider, {
      value: ctxValue,
      children: renderOrig(OrigType, rest),
    });
  }

  function AttachlyNativeMarkdownQuoteBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const assistantCtx = useContext(AttachlyAssistantMessageCtx);
    const alreadyInside = useContext(AttachlyInsideNativeMarkdownCtx);
    const existingItems = rest.contextMenuItems as readonly NativeContextMenuItem[] | undefined;
    const serverId = assistantCtx?.serverId;
    const agentId = assistantCtx?.agentId;

    const mergedContextMenuItems = useMemo<readonly NativeContextMenuItem[] | undefined>(() => {
      if (!assistantCtx || alreadyInside) return existingItems;
      const list = Array.isArray(existingItems) ? existingItems : [];
      if (list.some((item) => item?.text === "Add to chat")) {
        return list;
      }
      return [
        ...list,
        {
          text: "Add to chat",
          icon: "quote.bubble",
          onPress: ({ text }) => {
            if (typeof text === "string" && text.trim().length > 0) {
              addQuoteToLiveComposer({
                text,
                source: "assistant",
                agentId,
                serverId,
              });
            }
          },
        },
      ];
    }, [agentId, alreadyInside, assistantCtx, existingItems, serverId]);

    if (!assistantCtx || alreadyInside) {
      return renderOrig(OrigType, rest);
    }

    return origJsx(AttachlyInsideNativeMarkdownCtx.Provider, {
      value: true,
      children: renderOrig(OrigType, {
        ...rest,
        contextMenuItems: mergedContextMenuItems,
      }),
    });
  }

  function AttachlyPluginTimelineBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      agentId: string;
      serverId: string;
      [key: string]: unknown;
    };
    const alreadyInside = useContext(AttachlyPluginTimelineCtx);
    const serverId = rest.serverId;
    const agentId = rest.agentId;
    const timelineCtx = useMemo(() => ({ serverId, agentId }), [agentId, serverId]);
    const assistantCtx = useMemo<AssistantMessageContextValue>(
      () => ({ serverId, agentId }),
      [agentId, serverId],
    );
    if (alreadyInside) {
      return renderOrig(OrigType, rest);
    }
    return origJsx(AttachlyPluginTimelineCtx.Provider, {
      value: timelineCtx,
      children: origJsx(AttachlyAssistantMessageCtx.Provider, {
        value: assistantCtx,
        children: renderOrig(OrigType, rest),
      }),
    });
  }

  function AttachlyNativeCleanlyMarkdownBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      text: string;
      color?: string;
      theme?: { colors?: { foreground?: string } };
      [key: string]: unknown;
    };
    const timelineCtx = useContext(AttachlyPluginTimelineCtx);
    const insidePressable = useContext(AttachlyInsidePressableCtx);
    const insideText = useContext(AttachlyInsidePluginTextCtx);
    const insideMarkdown = useContext(AttachlyInsideNativeMarkdownCtx);
    const hasCustomToneColor =
      typeof rest.color === "string" &&
      rest.color.length > 0 &&
      rest.color !== rest.theme?.colors?.foreground;

    // Upgrade Cleanly's neutral block MarkdownText (Callout, Text, Draft) on native mobile to Paseo's
    // native <Markdown> (EnrichedMarkdownText) so selecting text includes "Add to chat" in the OS menu.
    if (
      !timelineCtx ||
      insidePressable ||
      insideText ||
      insideMarkdown ||
      hasCustomToneColor ||
      !rest.text.trim()
    ) {
      return renderOrig(OrigType, rest);
    }
    return origJsx(Markdown, { children: rest.text });
  }

  function AttachlyNativePluginPressableBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const timelineCtx = useContext(AttachlyPluginTimelineCtx);
    const alreadyInside = useContext(AttachlyInsidePressableCtx);
    if (!timelineCtx || alreadyInside) {
      return renderOrig(OrigType, rest);
    }
    return origJsx(AttachlyInsidePressableCtx.Provider, {
      value: true,
      children: renderOrig(OrigType, rest),
    });
  }

  function AttachlyNativePluginTextBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const timelineCtx = useContext(AttachlyPluginTimelineCtx);
    const insidePressable = useContext(AttachlyInsidePressableCtx);
    const insideText = useContext(AttachlyInsidePluginTextCtx);
    const insideMarkdown = useContext(AttachlyInsideNativeMarkdownCtx);
    if (
      !timelineCtx ||
      insidePressable ||
      insideText ||
      insideMarkdown ||
      rest.selectable === true ||
      rest.selectable === false
    ) {
      return renderOrig(OrigType, rest);
    }
    return origJsx(AttachlyInsidePluginTextCtx.Provider, {
      value: true,
      children: renderOrig(OrigType, { ...rest, selectable: true }),
    });
  }

  function AttachlyPopoverBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const override = useContext(AttachlyPopoverCtx);
    if (override !== null) {
      return origJsx(OrigType, {
        ...rest,
        visible: override.visible,
        options: override.options,
        selectedIndex: override.selectedIndex,
        onSelect: override.onSelect,
        status: override.status,
      });
    }
    // Safety net for tabs mounted prior to plugin load that haven't remounted ComposerAutocompleteBinding yet.
    const opts = Array.isArray(rest.options) ? rest.options : [];
    const looksLikeNativeFileMenu =
      rest.visible === true &&
      opts.length > 0 &&
      opts.every((item) => {
        const icon = asRecord(item)?.icon;
        return icon === "file" || icon === "directory";
      });
    if (looksLikeNativeFileMenu) {
      return origJsx(OrigType, { ...rest, visible: false, options: [] });
    }
    return origJsx(OrigType, rest);
  }

  function AttachlyPromptEditorBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const editorCtx = useContext(AttachlyComposerEditorCtx);
    const activeMention = editorCtx?.activeMention ?? null;
    const activeMentionKey = activeMention ? `${activeMention.start}:${activeMention.end}` : "";
    const activeMentionRef = useRef<MentionRange | null>(activeMention);
    activeMentionRef.current = activeMention;
    const userInputSourceRef = editorCtx?.userInputRef;
    const suppressedMentionStartRef = editorCtx?.suppressedMentionStartRef;
    const localPlacedPillsRef = useRef<Set<string>>(new Set());
    const placedPillsRef = editorCtx?.placedPillsRef ?? localPlacedPillsRef;

    const basePrompt = rest.prompt;
    const pillLookup = editorCtx?.pillLookup;
    // Include activeMentionKey so PromptSession.update re-runs readTokens immediately when a mention ends.
    const wrappedPrompt = useMemo(
      () =>
        pillLookup && pillLookup.size > 0
          ? wrapPromptLanguageWithAttachlyPills(basePrompt, pillLookup, {
              getActiveMention: () => activeMentionRef.current,
              getPrevSource: () => userInputSourceRef?.current,
              getSuppressedMentionStart: () => suppressedMentionStartRef?.current ?? null,
              placedPillsRef,
            })
          : basePrompt,
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [activeMentionKey, basePrompt, pillLookup, suppressedMentionStartRef, userInputSourceRef],
    );

    if (wrappedPrompt === basePrompt) {
      return renderOrig(OrigType, rest);
    }
    return renderOrig(OrigType, { ...rest, prompt: wrappedPrompt });
  }

  function AttachlyPromptTextBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const msgCtx = useContext(AttachlyUserMessageCtx);
    const basePrompt = rest.prompt;
    const pillLookup = msgCtx?.pillLookup;
    const hasAttachments = msgCtx?.hasAttachments ?? false;

    const wrappedPrompt = useMemo(
      () =>
        pillLookup && pillLookup.size > 0
          ? wrapPromptLanguageWithAttachlyPills(basePrompt, pillLookup, {
              fallbackQuotedMentions: hasAttachments,
            })
          : basePrompt,
      [basePrompt, hasAttachments, pillLookup],
    );

    if (wrappedPrompt === basePrompt) {
      return renderOrig(OrigType, rest);
    }
    return renderOrig(OrigType, { ...rest, prompt: wrappedPrompt });
  }

  function AttachlyExplorerBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      serverId?: string;
      workspace?: { serverId?: string; workspaceId?: string; id?: string } | null;
      workspaceRoot: string;
      [key: string]: unknown;
    };
    const ws = asRecord(rest.workspace);
    const serverId =
      (typeof rest.serverId === "string" && rest.serverId) ||
      (typeof ws?.serverId === "string" ? ws.serverId : "");
    const workspaceId =
      (typeof ws?.workspaceId === "string" && ws.workspaceId) ||
      (typeof ws?.id === "string" && ws.id) ||
      null;
    const workspaceRoot = rest.workspaceRoot;

    useEffect(() => {
      if (serverId && workspaceId && workspaceRoot) {
        rememberWorkspaceRoot(serverId, workspaceId, workspaceRoot);
      }
    }, [serverId, workspaceId, workspaceRoot]);

    const ctxValue = useMemo<ExplorerContextValue>(
      () => ({ serverId, workspaceRoot }),
      [serverId, workspaceRoot],
    );
    return origJsx(AttachlyExplorerCtx.Provider, {
      value: ctxValue,
      children: origJsx(OrigType, rest),
    });
  }

  function AttachlyFolderRowBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      serverId: string;
      workspaceId?: string | null;
      entry: { kind: "directory"; path: string; name: string };
      onAddToChat?: (path: string) => void;
      testID?: string;
      [key: string]: unknown;
    };

    const explorerCtx = useContext(AttachlyExplorerCtx);
    const hasNativeDndDraggableRef = useRef<boolean>(false);
    const workspaceRoot =
      explorerCtx?.workspaceRoot ?? getWorkspaceRoot(rest.serverId, rest.workspaceId) ?? "";

    useEffect(() => {
      if (workspaceRoot && rest.workspaceId) {
        rememberWorkspaceRoot(rest.serverId, rest.workspaceId, workspaceRoot);
      }
    }, [rest.serverId, rest.workspaceId, workspaceRoot]);

    const fullFolderPath = useMemo(
      () => buildAbsoluteFolderPath(workspaceRoot, rest.entry.path),
      [rest.entry.path, workspaceRoot],
    );

    const onAddToChat = rest.onAddToChat;
    const onAddFolderToChat = useMemo(() => {
      if (typeof onAddToChat !== "function") return undefined;
      return () => {
        registerAttachedFolder(fullFolderPath);
        onAddToChat(fullFolderPath);
      };
    }, [fullFolderPath, onAddToChat]);

    const folderRowValue = useMemo<FolderRowContextValue>(
      () => ({
        serverId: rest.serverId,
        workspaceId: rest.workspaceId,
        fullFolderPath,
        testID: rest.testID,
        onAddFolderToChat,
        hasNativeDndDraggableRef,
      }),
      [fullFolderPath, onAddFolderToChat, rest.serverId, rest.testID, rest.workspaceId],
    );

    return origJsx(AttachlyFolderRowCtx.Provider, {
      value: folderRowValue,
      children: origJsx(OrigType, rest),
    });
  }

  function AttachlyFolderWorkspaceDraggableBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const folderRow = useContext(AttachlyFolderRowCtx);
    if (!folderRow || !folderRow.workspaceId || !folderRow.fullFolderPath) {
      return renderOrig(OrigType, rest);
    }
    // Paseo >=0.23.0 uses @/dnd WorkspaceFileDraggable with disabled={isDirectory}; enable it for folders.
    folderRow.hasNativeDndDraggableRef.current = true;
    return origJsx(OrigType, {
      ...rest,
      disabled: false,
      path: folderRow.fullFolderPath,
    });
  }

  function AttachlyFolderDragTrigger(rawProps: Record<string, unknown>) {
    const {
      __attachlyOrigType: OrigType,
      triggerRef: existingTriggerRef,
      ...rest
    } = rawProps as {
      __attachlyOrigType: unknown;
      triggerRef?: Ref<unknown>;
      testID?: string;
      [key: string]: unknown;
    };

    const folderRow = useContext(AttachlyFolderRowCtx);
    const [element, setElement] = useState<WebElementLike | null>(null);
    const canDrag =
      Platform.OS === "web" &&
      Boolean(
        folderRow &&
          folderRow.testID === rest.testID &&
          folderRow.serverId &&
          folderRow.workspaceId &&
          folderRow.fullFolderPath,
      );

    const mergedRef = useCallback(
      (node: unknown) => {
        assignRef(existingTriggerRef, node);
        if (Platform.OS === "web") {
          setElement((node as WebElementLike | null) ?? null);
        }
      },
      [existingTriggerRef],
    );

    useEffect(() => {
      if (!canDrag || !element || !folderRow || !folderRow.workspaceId) {
        return;
      }
      const { serverId, workspaceId, fullFolderPath, hasNativeDndDraggableRef } = folderRow;

      // In Paseo >=0.23.0, child WorkspaceFileDraggable handles pointer drag via @/dnd;
      // do not set HTML5 element.draggable=true (which would hijack pointer events) — only mark folder path.
      if (hasNativeDndDraggableRef.current) {
        const handlePointerDown = () => {
          registerAttachedFolder(fullFolderPath);
        };
        element.addEventListener("pointerdown", handlePointerDown, true);
        return () => {
          element.removeEventListener("pointerdown", handlePointerDown, true);
        };
      }

      element.draggable = true;
      clearDescendantNonDraggable(element);

      // Paseo <=0.22.x: native useWorkspaceFileDragSource sets draggable=false on the inner entryInfo View for
      // directories; clear it on pointerdown right before the browser starts drag detection.
      const handlePointerDown = () => {
        element.draggable = true;
        clearDescendantNonDraggable(element);
      };
      const handleDragStart = (rawEvent: unknown) => {
        const event = rawEvent as WebDragEventLike;
        if (!event?.dataTransfer) return;
        registerAttachedFolder(fullFolderPath);
        event.dataTransfer.effectAllowed = "copy";
        event.dataTransfer.setData(
          WORKSPACE_FILE_DRAG_MIME,
          serializeFolderDragPayload({ serverId, workspaceId, folderPath: fullFolderPath }),
        );
      };

      element.addEventListener("pointerdown", handlePointerDown, true);
      element.addEventListener("dragstart", handleDragStart);
      return () => {
        element.draggable = false;
        element.removeEventListener("pointerdown", handlePointerDown, true);
        element.removeEventListener("dragstart", handleDragStart);
      };
    }, [canDrag, element, folderRow]);

    if (!canDrag) {
      return origJsx(OrigType, { ...rest, ...(existingTriggerRef ? { triggerRef: existingTriggerRef } : {}) });
    }
    return origJsx(OrigType, { ...rest, triggerRef: mergedRef });
  }

  function AttachlyFolderMenuBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, children, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      testID?: string;
      children?: ReactNode;
      [key: string]: unknown;
    };

    const folderRow = useContext(AttachlyFolderRowCtx);
    const anchorKey = useMemo(() => {
      if (
        !folderRow ||
        !folderRow.onAddFolderToChat ||
        !folderRow.testID ||
        rest.testID !== `${folderRow.testID}-context-menu`
      ) {
        return null;
      }
      return findFolderMenuAnchorKey(children);
    }, [children, folderRow, rest.testID]);

    const menuCtx = useMemo<FolderMenuContextValue | null>(() => {
      if (!anchorKey || !folderRow?.testID || !folderRow.onAddFolderToChat) {
        return null;
      }
      return {
        anchorTestID: `${folderRow.testID}-${anchorKey}`,
        addToChatTestID: `${folderRow.testID}-add-to-chat`,
        onAddFolderToChat: folderRow.onAddFolderToChat,
      };
    }, [anchorKey, folderRow]);

    if (!menuCtx) {
      return origJsx(OrigType, { ...rest, children });
    }

    // Wrap children INSIDE ContextMenuContent so the provider travels through MenuSurface's Portal.
    const wrappedChildren = origJsx(AttachlyFolderMenuCtx.Provider, {
      value: menuCtx,
      children,
    });
    return origJsx(OrigType, { ...rest, children: wrappedChildren });
  }

  function AttachlyFolderMenuItemBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      testID?: string;
      [key: string]: unknown;
    };
    const menuCtx = useContext(AttachlyFolderMenuCtx);
    if (!menuCtx || rest.testID !== menuCtx.anchorTestID) {
      return origJsx(OrigType, rest);
    }

    const leading = origJsx(MutedIcon, { name: "MessageSquarePlus", size: 14 });

    return origJsxs(Fragment, {
      children: [
        // Null ctx stops the anchor's inner MenuItem (same testID) from injecting a second copy.
        origJsx(
          AttachlyFolderMenuCtx.Provider,
          { value: null, children: renderOrig(OrigType, rest) },
          "attachly-anchor",
        ),
        origJsx(
          OrigType,
          {
            leading,
            onSelect: menuCtx.onAddFolderToChat,
            testID: menuCtx.addToChatTestID,
            children: "Add to chat",
          },
          "attachly-add-to-chat",
        ),
      ],
    });
  }

  function AttachlyAssistantFileLinkBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      serverId: string;
      workspace?: { serverId?: string; workspaceId?: string; id?: string } | null;
      workspaceRoot?: string;
      relativePathBase?: string;
      [key: string]: unknown;
    };
    const ws = asRecord(rest.workspace);
    const serverId =
      (typeof ws?.serverId === "string" && ws.serverId) ||
      (typeof rest.serverId === "string" ? rest.serverId : "");
    const workspaceId =
      (typeof ws?.workspaceId === "string" && ws.workspaceId) ||
      (typeof ws?.id === "string" && ws.id) ||
      null;
    const workspaceRoot = typeof rest.workspaceRoot === "string" ? rest.workspaceRoot : "";
    const relativePathBase =
      typeof rest.relativePathBase === "string" ? rest.relativePathBase : undefined;

    const ctxValue = useMemo<AssistantFileLinkContextValue>(
      () => ({ serverId, workspaceId, workspaceRoot, relativePathBase }),
      [relativePathBase, serverId, workspaceId, workspaceRoot],
    );

    return origJsx(AttachlyAssistantFileLinkCtx.Provider, {
      value: ctxValue,
      children: renderOrig(OrigType, rest),
    });
  }

  function AttachlyMarkdownLinkBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      link: { url: string; sourceType?: string };
      anchorProps?: { href?: string; [key: string]: unknown };
      [key: string]: unknown;
    };
    const fileLinkCtx = useContext(AttachlyAssistantFileLinkCtx);
    const alreadyInside = useContext(AttachlyMarkdownLinkCtx);
    const destinationRef = useRef<string | null>(null);
    const linkCtxValue = useMemo<MarkdownLinkContextValue>(() => ({ destinationRef }), []);

    const linkUrl = rest.link.url;
    const anchorHref = typeof rest.anchorProps?.href === "string" ? rest.anchorProps.href : undefined;

    const directTarget = useMemo(() => {
      if (!fileLinkCtx || alreadyInside) return null;
      return parseAssistantFileLinkTarget({
        url: linkUrl,
        href: anchorHref,
        workspaceRoot: fileLinkCtx.workspaceRoot,
        relativePathBase: fileLinkCtx.relativePathBase,
      });
    }, [alreadyInside, anchorHref, fileLinkCtx, linkUrl]);

    const handleDragStart = useCallback(
      (rawEvent: unknown) => {
        if (!fileLinkCtx) return;
        const event = rawEvent as WebDragEventLike & { currentTarget?: unknown };
        if (!event?.dataTransfer) return;

        const target = parseAssistantFileLinkTarget({
          url: linkUrl,
          href: anchorHref,
          tooltipDestination: destinationRef.current,
          workspaceRoot: fileLinkCtx.workspaceRoot,
          relativePathBase: fileLinkCtx.relativePathBase,
        });
        if (!target) return;

        let serverId = fileLinkCtx.serverId;
        let workspaceId = fileLinkCtx.workspaceId;
        if (!serverId || !workspaceId) {
          const fallback = resolveWorkspaceFromNearestComposer(event.currentTarget);
          if (fallback) {
            serverId = serverId || fallback.serverId;
            workspaceId = workspaceId || fallback.workspaceId;
          }
        }
        if (!serverId || !workspaceId) return;

        if (target.isDirectory) {
          registerAttachedFolder(target.path);
        }
        try {
          event.dataTransfer.clearData?.();
        } catch {
          // Ignore browser clearData restrictions.
        }
        event.dataTransfer.effectAllowed = "copy";
        event.dataTransfer.setData(
          WORKSPACE_FILE_DRAG_MIME,
          serializeWorkspaceFileDragPayload({
            serverId,
            workspaceId,
            path: target.path,
            selection: target.selection,
          }),
        );
      },
      [anchorHref, fileLinkCtx, linkUrl],
    );

    if (!fileLinkCtx || alreadyInside || Platform.OS !== "web") {
      return renderOrig(OrigType, rest);
    }

    const inner = origJsx(AttachlyMarkdownLinkCtx.Provider, {
      value: linkCtxValue,
      children: renderOrig(OrigType, rest),
    });

    if (!directTarget) {
      return inner;
    }

    return origJsx("span", {
      style: { display: "inline" },
      draggable: true,
      onDragStart: handleDragStart,
      "data-attachly-file-link": "true",
      children: inner,
    });
  }

  function AttachlyLinkDestinationObserver(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const linkCtx = useContext(AttachlyMarkdownLinkCtx);
    const childProps = isValidElement(rest.children) ? asRecord(rest.children.props) : null;
    const destination = typeof childProps?.destination === "string" ? childProps.destination : null;

    useLayoutEffect(() => {
      if (linkCtx && destination) {
        linkCtx.destinationRef.current = destination;
      }
    }, [destination, linkCtx]);

    return renderOrig(OrigType, rest);
  }

  function AttachlyCompactAttachmentsBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, entries, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      entries: readonly Record<string, unknown>[];
      [key: string]: unknown;
    };
    const editorCtx = useContext(AttachlyComposerEditorCtx);
    const msgCtx = useContext(AttachlyUserMessageCtx);
    const folderVersion = useSyncExternalStore(
      subscribeFolderRegistry,
      getFolderRegistryVersion,
      getFolderRegistryVersion,
    );

    const enhancedEntries = useMemo(() => {
      if (!Array.isArray(entries) || entries.length === 0 || folderVersion < 0) return entries;
      let changed = false;
      const next = entries.map((entry) => {
        if (!entry) return entry;
        if (
          (entry.testID === "composer-workspace-file-attachment-pill" ||
            entry.testID === "composer-restored-attachment-pill" ||
            msgCtx !== null) &&
          typeof entry.detail === "string" &&
          isAttachedFolder(entry.detail)
        ) {
          changed = true;
          return {
            ...entry,
            type: "Folder",
            kind: { type: "file", fileType: "Folder" },
            lead: {
              type: "icon",
              icon: origJsx(MutedIcon, { name: "Folder", size: 14 }),
            },
          };
        }
        if (
          typeof entry.title === "string" &&
          (entry.testID === "composer-restored-attachment-pill" ||
            entry.type === "Text" ||
            entry.type === "" ||
            entry.type === undefined)
        ) {
          const trimmedTitle = entry.title.trim();
          const customInfo =
            editorCtx?.customAttachmentByTitle.get(trimmedTitle) ??
            msgCtx?.customAttachmentByTitle.get(trimmedTitle);
          if (customInfo) {
            changed = true;
            return {
              ...entry,
              type: customInfo.type,
              detail: customInfo.subtitle,
              kind: { type: "file", fileType: customInfo.type },
              lead: {
                type: "icon",
                icon: origJsx(MutedIcon, { name: customInfo.iconName, size: 14 }),
              },
            };
          }
          const restoredWs = editorCtx?.restoredWorkspaceByTitle.get(trimmedTitle);
          if (restoredWs) {
            changed = true;
            if (restoredWs.isFolder) {
              return {
                ...entry,
                type: "Folder",
                detail: restoredWs.path,
                kind: { type: "file", fileType: "Folder" },
                lead: {
                  type: "icon",
                  icon: origJsx(MutedIcon, { name: "Folder", size: 14 }),
                },
              };
            }
            return {
              ...entry,
              detail: restoredWs.subtitle,
            };
          }
          const sentFolderPath = msgCtx?.folderByTitle.get(trimmedTitle);
          if (sentFolderPath) {
            changed = true;
            return {
              ...entry,
              type: "Folder",
              detail: sentFolderPath,
              kind: { type: "file", fileType: "Folder" },
              lead: {
                type: "icon",
                icon: origJsx(MutedIcon, { name: "Folder", size: 14 }),
              },
            };
          }
          const quoteSource =
            msgCtx?.quoteSourceByTitle.get(trimmedTitle) ??
            getQuotedMessageMeta(trimmedTitle)?.source;
          if (quoteSource) {
            changed = true;
            return {
              ...entry,
              type: "Quote",
              detail: formatQuoteSubtitle(quoteSource),
              lead: {
                type: "icon",
                icon: origJsx(MutedIcon, { name: "TextQuote", size: 14 }),
              },
            };
          }
        }
        return entry;
      });
      return changed ? next : entries;
    }, [
      editorCtx?.customAttachmentByTitle,
      editorCtx?.restoredWorkspaceByTitle,
      entries,
      folderVersion,
      msgCtx,
    ]);

    return renderOrig(OrigType, { ...rest, entries: enhancedEntries });
  }

  function AttachlyAttachmentLabelBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, subtitle, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      subtitle: string;
      icon: unknown;
      title: string;
      [key: string]: unknown;
    };
    const msgCtx = useContext(AttachlyUserMessageCtx);
    const editorCtx = useContext(AttachlyComposerEditorCtx);
    const folderVersion = useSyncExternalStore(
      subscribeFolderRegistry,
      getFolderRegistryVersion,
      getFolderRegistryVersion,
    );
    if (folderVersion < 0) {
      return origJsx(OrigType, { ...rest, subtitle });
    }
    if (isAttachedFolder(subtitle)) {
      const folderIcon = origJsx(MutedIcon, { name: "Folder", size: 14 });
      return origJsx(OrigType, { ...rest, subtitle, icon: folderIcon });
    }
    if (subtitle === "Text" && typeof rest.title === "string") {
      const trimmedTitle = rest.title.trim();
      const customInfo =
        editorCtx?.customAttachmentByTitle.get(trimmedTitle) ??
        msgCtx?.customAttachmentByTitle.get(trimmedTitle);
      if (customInfo) {
        const customIcon = origJsx(MutedIcon, { name: customInfo.iconName, size: 14 });
        return origJsx(OrigType, { ...rest, subtitle: customInfo.subtitle, icon: customIcon });
      }
      const restoredWs = editorCtx?.restoredWorkspaceByTitle.get(trimmedTitle);
      if (restoredWs) {
        if (restoredWs.isFolder) {
          const folderIcon = origJsx(MutedIcon, { name: "Folder", size: 14 });
          return origJsx(OrigType, { ...rest, subtitle: restoredWs.path, icon: folderIcon });
        }
        return origJsx(OrigType, { ...rest, subtitle: restoredWs.subtitle });
      }
      const sentFolderPath = msgCtx?.folderByTitle.get(trimmedTitle);
      if (sentFolderPath) {
        const folderIcon = origJsx(MutedIcon, { name: "Folder", size: 14 });
        return origJsx(OrigType, { ...rest, subtitle: sentFolderPath, icon: folderIcon });
      }
      const quoteSource =
        msgCtx?.quoteSourceByTitle.get(trimmedTitle) ?? getQuotedMessageMeta(trimmedTitle)?.source;
      if (quoteSource) {
        const quoteIcon = origJsx(MutedIcon, { name: "TextQuote", size: 14 });
        return origJsx(OrigType, {
          ...rest,
          subtitle: formatQuoteSubtitle(quoteSource),
          icon: quoteIcon,
        });
      }
    }
    return origJsx(OrigType, { ...rest, subtitle });
  }

  function AttachlyPluginTileBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const iconUri = useSyncExternalStore(
      subscribeFolderRegistry,
      getAttachlyIconUri,
      getAttachlyIconUri,
    );
    return origJsx(OrigType, iconUri ? { ...rest, icon: iconUri } : rest);
  }

  function AttachlyWorkspaceTabDragScopeBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps as {
      __attachlyOrigType: unknown;
      allowCrossPane: boolean;
      onMoveTabToPane: (tabId: string, paneId: string) => void;
      onReorderTabsInPane: (paneId: string, tabIds: string[]) => void;
      onSplitPane: (input: unknown) => void;
      [key: string]: unknown;
    };
    const dragTabToAttach = useSyncExternalStore(
      subscribeFolderRegistry,
      getDragTabToAttach,
      getDragTabToAttach,
    );

    const origOnSplitPane = rest.onSplitPane;
    const origOnMoveTabToPane = rest.onMoveTabToPane;
    const origOnReorderTabsInPane = rest.onReorderTabsInPane;

    const guardedOnSplitPane = useCallback(
      (input: unknown) => {
        if (getDragTabToAttach()) return;
        origOnSplitPane(input);
      },
      [origOnSplitPane],
    );
    const guardedOnMoveTabToPane = useCallback(
      (tabId: string, paneId: string) => {
        if (getDragTabToAttach()) return;
        origOnMoveTabToPane(tabId, paneId);
      },
      [origOnMoveTabToPane],
    );
    const guardedOnReorderTabsInPane = useCallback(
      (paneId: string, tabIds: string[]) => {
        if (getDragTabToAttach() && wasTabJustAttachedToComposer()) return;
        origOnReorderTabsInPane(paneId, tabIds);
      },
      [origOnReorderTabsInPane],
    );

    if (!dragTabToAttach) {
      return renderOrig(OrigType, rest);
    }

    return renderOrig(OrigType, {
      ...rest,
      allowCrossPane: false,
      onSplitPane: guardedOnSplitPane,
      onMoveTabToPane: guardedOnMoveTabToPane,
      onReorderTabsInPane: guardedOnReorderTabsInPane,
    });
  }

  function AttachlySplitDropZoneBridge(rawProps: Record<string, unknown>) {
    const { __attachlyOrigType: OrigType, ...rest } = rawProps;
    const dragTabToAttach = useSyncExternalStore(
      subscribeFolderRegistry,
      getDragTabToAttach,
      getDragTabToAttach,
    );
    if (!dragTabToAttach) {
      return renderOrig(OrigType, rest);
    }
    if ("active" in rest && "preview" in rest) {
      return renderOrig(OrigType, { ...rest, active: false, preview: null });
    }
    return renderOrig(OrigType, { ...rest, disabled: true });
  }

  const ownWrappers = new Set<unknown>([
    AttachlyAnchorBridge,
    AttachlyAutocompleteBinding,
    AttachlyRichComposerInputBridge,
    AttachlyRichComposerInput,
    AttachlyNativeComposerInput,
    AttachlyNativeMessageText,
    AttachlyComposerObserverBridge,
    AttachlyAssistantMessageBridge,
    AttachlyNativeMarkdownQuoteBridge,
    AttachlyUserMessageBridge,
    AttachlyUserMessageTextBridge,
    AttachlyPluginTimelineBridge,
    AttachlyNativeCleanlyMarkdownBridge,
    AttachlyNativePluginPressableBridge,
    AttachlyNativePluginTextBridge,
    AttachlyPopoverBridge,
    AttachlyPromptEditorBridge,
    AttachlyPromptTextBridge,
    AttachlyExplorerBridge,
    AttachlyFolderRowBridge,
    AttachlyFolderWorkspaceDraggableBridge,
    AttachlyFolderDragTrigger,
    AttachlyFolderMenuBridge,
    AttachlyFolderMenuItemBridge,
    AttachlyCompactAttachmentsBridge,
    AttachlyAttachmentLabelBridge,
    AttachlyAssistantFileLinkBridge,
    AttachlyMarkdownLinkBridge,
    AttachlyLinkDestinationObserver,
    AttachlyPluginTileBridge,
    AttachlyWorkspaceTabDragScopeBridge,
    AttachlySplitDropZoneBridge,
    MutedIcon,
  ]);

  return {
    AttachlyAnchorBridge,
    AttachlyAutocompleteBinding,
    AttachlyRichComposerInputBridge,
    AttachlyPromptEditorBridge,
    AttachlyPromptTextBridge,
    AttachlyComposerObserverBridge,
    AttachlyAssistantMessageBridge,
    AttachlyNativeMarkdownQuoteBridge,
    AttachlyUserMessageBridge,
    AttachlyUserMessageTextBridge,
    AttachlyPluginTimelineBridge,
    AttachlyNativeCleanlyMarkdownBridge,
    AttachlyNativePluginPressableBridge,
    AttachlyNativePluginTextBridge,
    AttachlyPopoverBridge,
    AttachlyExplorerBridge,
    AttachlyFolderRowBridge,
    AttachlyFolderWorkspaceDraggableBridge,
    AttachlyFolderDragTrigger,
    AttachlyFolderMenuBridge,
    AttachlyFolderMenuItemBridge,
    AttachlyCompactAttachmentsBridge,
    AttachlyAttachmentLabelBridge,
    AttachlyAssistantFileLinkBridge,
    AttachlyMarkdownLinkBridge,
    AttachlyLinkDestinationObserver,
    AttachlyPluginTileBridge,
    AttachlyWorkspaceTabDragScopeBridge,
    AttachlySplitDropZoneBridge,
    ownWrappers,
  };
}

export function installAttachlyController(): () => void {
  const runtime = resolveMutableJsxRuntime();
  if (!runtime) return () => {};

  let state = runtime[PATCH_STATE_KEY] as PatchedRuntimeState | undefined;
  if (!state) {
    const origJsx = runtime.jsx;
    const origJsxs = runtime.jsxs;

    const nextState: PatchedRuntimeState = {
      origJsx,
      origJsxs,
      wrappedJsx: origJsx,
      wrappedJsxs: origJsxs,
      refCount: 0,
      disposeSideEffects: null,
    };

    const wrappers = createWrappers(origJsx, origJsxs);

    const wrapCall = (orig: JsxFn): JsxFn =>
      function attachlyJsx(type: unknown, props: Record<string, unknown>, key?: unknown): unknown {
        if (
          nextState.refCount > 0 &&
          (typeof type === "function" || (typeof type === "object" && type !== null)) &&
          props &&
          typeof props === "object" &&
          !wrappers.ownWrappers.has(type)
        ) {
          const resolvedKey = key !== undefined ? key : props.key;

          if (isNativeInteractiveComposerProps(props)) {
            return origJsx(
              wrappers.AttachlyComposerObserverBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isAutocompleteAnchorProps(props)) {
            return origJsx(
              wrappers.AttachlyAnchorBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isComposerAutocompleteBindingProps(props)) {
            return origJsx(
              wrappers.AttachlyAutocompleteBinding,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isComposerRichTextInputProps(props)) {
            return origJsx(
              wrappers.AttachlyRichComposerInputBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isWebPromptEditorProps(props)) {
            return origJsx(
              wrappers.AttachlyPromptEditorBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isWebPromptTextProps(props)) {
            return origJsx(
              wrappers.AttachlyPromptTextBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isNativeAssistantMessageContainerProps(props)) {
            return origJsx(
              wrappers.AttachlyAssistantMessageBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isNativeEnrichedMarkdownProps(props)) {
            return origJsx(
              wrappers.AttachlyNativeMarkdownQuoteBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isUserMessageProps(props)) {
            return origJsx(
              wrappers.AttachlyUserMessageBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isUserMessageTextProps(props)) {
            return origJsx(
              wrappers.AttachlyUserMessageTextBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isNativePluginTimelineItemProps(props)) {
            return origJsx(
              wrappers.AttachlyPluginTimelineBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isNativeCleanlyMarkdownTextProps(props)) {
            return origJsx(
              wrappers.AttachlyNativeCleanlyMarkdownBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (Platform.OS !== "web" && type === Pressable) {
            return origJsx(
              wrappers.AttachlyNativePluginPressableBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (Platform.OS !== "web" && type === Text && isNativePluginTextCandidate(props)) {
            return origJsx(
              wrappers.AttachlyNativePluginTextBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isComposerAutocompleteProps(props)) {
            return origJsx(
              wrappers.AttachlyPopoverBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isFileExplorerPaneContentProps(props)) {
            return origJsx(
              wrappers.AttachlyExplorerBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isDirectoryTreeRowItemProps(props)) {
            return origJsx(
              wrappers.AttachlyFolderRowBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isWorkspaceFileDraggableProps(props)) {
            return origJsx(
              wrappers.AttachlyFolderWorkspaceDraggableBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isExplorerRowTriggerProps(props)) {
            return origJsx(
              wrappers.AttachlyFolderDragTrigger,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isExplorerContextMenuContentProps(props)) {
            return origJsx(
              wrappers.AttachlyFolderMenuBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isExplorerReferenceMenuItemProps(props)) {
            return origJsx(
              wrappers.AttachlyFolderMenuItemBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isCompactAttachmentsProps(props)) {
            return origJsx(
              wrappers.AttachlyCompactAttachmentsBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isAttachmentLabelProps(props)) {
            return origJsx(
              wrappers.AttachlyAttachmentLabelBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isAssistantFileLinkResolverProviderProps(props)) {
            return origJsx(
              wrappers.AttachlyAssistantFileLinkBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isMarkdownLinkProps(props)) {
            return origJsx(
              wrappers.AttachlyMarkdownLinkBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isMarkdownLinkTooltipContentProps(props)) {
            return origJsx(
              wrappers.AttachlyLinkDestinationObserver,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isAttachlyLocalPluginTileProps(props)) {
            return origJsx(
              wrappers.AttachlyPluginTileBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isWorkspaceTabDragScopeProps(props)) {
            return origJsx(
              wrappers.AttachlyWorkspaceTabDragScopeBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isSplitDropZoneProps(props)) {
            return origJsx(
              wrappers.AttachlySplitDropZoneBridge,
              { ...props, __attachlyOrigType: type },
              resolvedKey,
            );
          }

          if (isPromptTokenPillProps(props)) {
            const pill = props.pill as Record<string, unknown>;
            const rawLabel = pill.label as string;
            const rawSource = pill.source as string;
            const label =
              rawSource.startsWith("@") && !rawLabel.startsWith("@") ? `@${rawLabel}` : rawLabel;
            return orig(type, { ...props, pill: { ...pill, icon: null, label } }, key);
          }

          if (isMobileAttachmentMenuSheetProps(props)) {
            return orig(type, { ...props, sheetTitle: undefined }, key);
          }

          if (isMobilePasteImageMenuItemProps(props)) {
            return null;
          }
        }
        return orig(type, props, key);
      };

    nextState.wrappedJsx = wrapCall(origJsx);
    nextState.wrappedJsxs = wrapCall(origJsxs);

    try {
      runtime.jsx = nextState.wrappedJsx;
      runtime.jsxs = nextState.wrappedJsxs;
      runtime[PATCH_STATE_KEY] = nextState;
      state = nextState;
    } catch {
      runtime.jsx = origJsx;
      runtime.jsxs = origJsxs;
      return () => {};
    }
  }

  if (state.refCount === 0 && !state.disposeSideEffects) {
    const disposeStyles = installAttachlyStyles();
    const disposeSelectionQuote = installSelectionQuoteController();
    const disposeUniversalDrop = installUniversalDropController();
    state.disposeSideEffects = () => {
      disposeUniversalDrop();
      disposeSelectionQuote();
      disposeStyles();
    };
  }

  state.refCount += 1;
  return () => {
    state!.refCount = Math.max(0, state!.refCount - 1);
    if (state!.refCount === 0 && runtime[PATCH_STATE_KEY] === state) {
      state!.disposeSideEffects?.();
      state!.disposeSideEffects = null;
      if (runtime.jsx === state!.wrappedJsx) {
        runtime.jsx = state!.origJsx;
      }
      if (runtime.jsxs === state!.wrappedJsxs) {
        runtime.jsxs = state!.origJsxs;
      }
      delete runtime[PATCH_STATE_KEY];
    }
  };
}
