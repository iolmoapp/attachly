import type { PluginComposer, PluginComposerSelector } from "@getpaseo/plugin/client";
import type { OnChangeAttachmentsFn } from "../shared/composer-fiber";
import {
  appendMessageQuoteAttachment,
  buildMessageQuoteAttachment,
  buildMessageQuoteTitle,
  formatQuoteSubtitle,
  nextMessageQuoteNumber,
  parseMessageQuoteText,
  type MessageQuoteSource,
  type WireTextAttachment,
} from "../shared/mentions";
import type { QuoteButtonPosition } from "../shared/settings";

export const ATTACHLY_QUOTE_SOURCE_ID = "quote";
export type PluginComposersResolver = (
  selector: PluginComposerSelector,
) => readonly PluginComposer[];

const REGISTRY_KEY = Symbol.for("attachly.folderRegistry.v2");
const FOLDER_STORAGE_KEY = "attachly.attachedFolders.v1";
const QUOTE_STORAGE_KEY = "attachly.quotedMessages.v1";
const QUOTE_BUTTON_POS_STORAGE_KEY = "attachly.quoteButtonPosition.v1";
const DRAG_TAB_TO_ATTACH_STORAGE_KEY = "attachly.dragTabToAttach.v1";
const MAX_STORED_ENTRIES = 200;
const AGENT_ATTACHMENT_CACHE_TTL_MS = 15_000;
const MAX_CACHED_AGENTS = 64;

interface WebStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface QuotedMessageMeta {
  title: string;
  source: MessageQuoteSource;
  preview: string;
}

export interface RecoveredMessageAttachmentsRecord {
  messageId: string | null;
  clientMessageId: string | null;
  providerMessageId: string | null;
  timestampMs: number | null;
  displayText: string;
  cleanText: string;
  attachments: readonly WireTextAttachment[];
}

export type AgentMessageAttachmentsFetcher = (agentId: string) => Promise<{
  records: readonly RecoveredMessageAttachmentsRecord[];
  folderPaths: readonly string[];
}>;

interface AgentAttachmentsCacheEntry {
  records: readonly RecoveredMessageAttachmentsRecord[];
  fetchedAt: number;
  inFlight: boolean;
  attemptedKeys: Set<string>;
}

export interface LiveComposerRegistration {
  agentId: string;
  serverId: string;
  isFocused: boolean;
  onChangeAttachments: OnChangeAttachmentsFn;
}

interface LiveComposerEntry extends LiveComposerRegistration {
  token: symbol;
  touchedAt: number;
}

interface AttachlyRegistryState {
  folderPaths: Set<string>;
  quotedMessagesByTitle: Map<string, QuotedMessageMeta>;
  workspaceRootsByScopedKey: Map<string, string>;
  workspaceRootsById: Map<string, string>;
  iconUri: string | null;
  listeners: Set<() => void>;
  version: number;
  messageAttachmentsByAgent?: Map<string, AgentAttachmentsCacheEntry>;
  messageAttachmentsFetcher?: AgentMessageAttachmentsFetcher | null;
  quoteButtonPosition?: QuoteButtonPosition;
  dragTabToAttach?: boolean;
  lastTabAttachAt?: number;
  liveComposers?: Map<string, LiveComposerEntry>;
  pluginComposersResolver?: PluginComposersResolver | null;
}

function getPreferredStorage(): WebStorageLike | null {
  for (const key of ["localStorage", "sessionStorage"] as const) {
    try {
      const storage = (globalThis as unknown as Record<string, WebStorageLike | undefined>)[key];
      if (storage && typeof storage.getItem === "function" && typeof storage.setItem === "function") {
        return storage;
      }
    } catch {
      // Ignore restricted storage access.
    }
  }
  return null;
}

function loadPersistedFolders(): string[] {
  const storage = getPreferredStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(FOLDER_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === "string" && item.length > 0)
      : [];
  } catch {
    return [];
  }
}

function persistFolders(paths: ReadonlySet<string>): void {
  const storage = getPreferredStorage();
  if (!storage) return;
  try {
    const list = Array.from(paths).slice(-MAX_STORED_ENTRIES);
    storage.setItem(FOLDER_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function loadPersistedQuotes(): Array<[string, QuotedMessageMeta]> {
  const storage = getPreferredStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(QUOTE_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const entries: Array<[string, QuotedMessageMeta]> = [];
    for (const item of parsed) {
      if (
        item &&
        typeof item === "object" &&
        typeof (item as QuotedMessageMeta).title === "string" &&
        typeof (item as QuotedMessageMeta).source === "string"
      ) {
        const meta = item as QuotedMessageMeta;
        entries.push([
          meta.title,
          {
            title: meta.title,
            source:
              meta.source === "assistant" || meta.source === "user" ? meta.source : "message",
            preview: typeof meta.preview === "string" ? meta.preview : meta.title,
          },
        ]);
      }
    }
    return entries;
  } catch {
    return [];
  }
}

function persistQuotes(map: ReadonlyMap<string, QuotedMessageMeta>): void {
  const storage = getPreferredStorage();
  if (!storage) return;
  try {
    const list = Array.from(map.values()).slice(-MAX_STORED_ENTRIES);
    storage.setItem(QUOTE_STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function loadPersistedQuoteButtonPosition(): QuoteButtonPosition {
  const storage = getPreferredStorage();
  if (!storage) return "below";
  try {
    const raw = storage.getItem(QUOTE_BUTTON_POS_STORAGE_KEY);
    return raw === "above" ? "above" : "below";
  } catch {
    return "below";
  }
}

function persistQuoteButtonPosition(pos: QuoteButtonPosition): void {
  const storage = getPreferredStorage();
  if (!storage) return;
  try {
    storage.setItem(QUOTE_BUTTON_POS_STORAGE_KEY, pos);
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function loadPersistedDragTabToAttach(): boolean {
  const storage = getPreferredStorage();
  if (!storage) return false;
  try {
    return storage.getItem(DRAG_TAB_TO_ATTACH_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function persistDragTabToAttach(enabled: boolean): void {
  const storage = getPreferredStorage();
  if (!storage) return;
  try {
    storage.setItem(DRAG_TAB_TO_ATTACH_STORAGE_KEY, enabled ? "true" : "false");
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

function getState(): AttachlyRegistryState {
  const g = globalThis as unknown as Record<symbol, AttachlyRegistryState | undefined>;
  let state = g[REGISTRY_KEY];
  if (!state) {
    state = {
      folderPaths: new Set(loadPersistedFolders()),
      quotedMessagesByTitle: new Map(loadPersistedQuotes()),
      workspaceRootsByScopedKey: new Map(),
      workspaceRootsById: new Map(),
      iconUri: null,
      listeners: new Set(),
      version: 0,
      quoteButtonPosition: loadPersistedQuoteButtonPosition(),
      dragTabToAttach: loadPersistedDragTabToAttach(),
      lastTabAttachAt: 0,
      liveComposers: new Map(),
    };
    g[REGISTRY_KEY] = state;
  }
  return state;
}

function emit(): void {
  const state = getState();
  state.version += 1;
  for (const listener of state.listeners) {
    listener();
  }
}

export function registerAttachedFolder(fullPath: string): void {
  const normalized = fullPath.trim();
  if (!normalized) return;
  const state = getState();
  if (state.folderPaths.has(normalized)) return;
  state.folderPaths.add(normalized);
  persistFolders(state.folderPaths);
  emit();
}

export function isAttachedFolder(path: string | null | undefined): boolean {
  if (!path) return false;
  return getState().folderPaths.has(path.trim());
}

export function getAttachedFolderPaths(): ReadonlySet<string> {
  return getState().folderPaths;
}

export function registerQuotedMessage(meta: QuotedMessageMeta): void {
  const title = meta.title.trim();
  if (!title) return;
  const state = getState();
  const prev = state.quotedMessagesByTitle.get(title);
  if (prev && prev.source === meta.source && prev.preview === meta.preview) return;
  state.quotedMessagesByTitle.set(title, {
    title,
    source: meta.source,
    preview: meta.preview.slice(0, 240),
  });
  persistQuotes(state.quotedMessagesByTitle);
  emit();
}

export function getQuotedMessageMeta(title: string | null | undefined): QuotedMessageMeta | null {
  if (!title) return null;
  return getState().quotedMessagesByTitle.get(title.trim()) ?? null;
}

export function subscribeFolderRegistry(listener: () => void): () => void {
  const state = getState();
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
  };
}

export function getFolderRegistryVersion(): number {
  return getState().version;
}

export function rememberWorkspaceRoot(
  serverId: string | null | undefined,
  workspaceId: string | null | undefined,
  root: string | null | undefined,
): void {
  const trimmedRoot = root?.trim();
  if (!trimmedRoot) return;
  const state = getState();
  if (workspaceId) {
    state.workspaceRootsById.set(workspaceId, trimmedRoot);
    if (serverId) {
      state.workspaceRootsByScopedKey.set(`${serverId}:${workspaceId}`, trimmedRoot);
    }
  }
}

export function getWorkspaceRoot(
  serverId: string | null | undefined,
  workspaceId: string | null | undefined,
): string | null {
  const state = getState();
  if (serverId && workspaceId) {
    const scoped = state.workspaceRootsByScopedKey.get(`${serverId}:${workspaceId}`);
    if (scoped) return scoped;
  }
  if (workspaceId) {
    return state.workspaceRootsById.get(workspaceId) ?? null;
  }
  return null;
}

export function setAttachlyIconUri(uri: string | null): void {
  const state = getState();
  if (state.iconUri === uri) return;
  state.iconUri = uri;
  emit();
}

export function getAttachlyIconUri(): string | null {
  return getState().iconUri;
}

export function getQuoteButtonPosition(): QuoteButtonPosition {
  const state = getState();
  if (state.quoteButtonPosition === "above" || state.quoteButtonPosition === "below") {
    return state.quoteButtonPosition;
  }
  const loaded = loadPersistedQuoteButtonPosition();
  state.quoteButtonPosition = loaded;
  return loaded;
}

export function setQuoteButtonPosition(position: QuoteButtonPosition): void {
  const normalized: QuoteButtonPosition = position === "above" ? "above" : "below";
  const state = getState();
  if (state.quoteButtonPosition === normalized) return;
  state.quoteButtonPosition = normalized;
  persistQuoteButtonPosition(normalized);
  emit();
}

export function getDragTabToAttach(): boolean {
  const state = getState();
  if (typeof state.dragTabToAttach === "boolean") {
    return state.dragTabToAttach;
  }
  const loaded = loadPersistedDragTabToAttach();
  state.dragTabToAttach = loaded;
  return loaded;
}

export function setDragTabToAttach(enabled: boolean): void {
  const normalized = Boolean(enabled);
  const state = getState();
  if (state.dragTabToAttach === normalized) return;
  state.dragTabToAttach = normalized;
  persistDragTabToAttach(normalized);
  emit();
}

export function markTabAttachedToComposer(): void {
  getState().lastTabAttachAt = Date.now();
}

export function wasTabJustAttachedToComposer(windowMs = 300): boolean {
  const ts = getState().lastTabAttachAt ?? 0;
  return ts > 0 && Date.now() - ts <= windowMs;
}

function getLiveComposers(): Map<string, LiveComposerEntry> {
  const state = getState();
  if (!state.liveComposers) {
    state.liveComposers = new Map();
  }
  return state.liveComposers;
}

export function registerLiveComposer(registration: LiveComposerRegistration): () => void {
  const key = `${registration.serverId}:${registration.agentId}`;
  const token = Symbol("attachly.liveComposer");
  const map = getLiveComposers();
  map.set(key, {
    ...registration,
    token,
    touchedAt: Date.now(),
  });
  return () => {
    const current = map.get(key);
    if (current && current.token === token) {
      map.delete(key);
    }
  };
}

function pickLiveComposerTarget(input: {
  agentId?: string;
  serverId?: string;
}): LiveComposerEntry | null {
  const map = getLiveComposers();
  if (map.size === 0) return null;

  if (input.serverId && input.agentId) {
    const exact = map.get(`${input.serverId}:${input.agentId}`);
    if (exact) return exact;
  }

  const all = Array.from(map.values());
  const pickNewest = (candidates: readonly LiveComposerEntry[]): LiveComposerEntry | null => {
    let best: LiveComposerEntry | null = null;
    for (const entry of candidates) {
      if (!best || entry.touchedAt > best.touchedAt) {
        best = entry;
      }
    }
    return best;
  };

  if (input.agentId) {
    const byAgent = pickNewest(all.filter((entry) => entry.agentId === input.agentId));
    if (byAgent) return byAgent;
  }

  if (input.serverId) {
    const sameServer = all.filter((entry) => entry.serverId === input.serverId);
    const focusedOnServer = pickNewest(sameServer.filter((entry) => entry.isFocused));
    if (focusedOnServer) return focusedOnServer;
    const anyOnServer = pickNewest(sameServer);
    if (anyOnServer) return anyOnServer;
  }

  const focusedAny = pickNewest(all.filter((entry) => entry.isFocused));
  if (focusedAny) return focusedAny;
  return pickNewest(all);
}

export function setPluginComposersResolver(resolver: PluginComposersResolver | null): void {
  getState().pluginComposersResolver = resolver;
}

function addQuoteViaPluginComposer(input: {
  cleaned: string;
  source: MessageQuoteSource;
  agentId?: string;
}): boolean {
  const resolver = getState().pluginComposersResolver;
  if (!resolver) return false;
  let composers: readonly PluginComposer[] = [];
  try {
    if (input.agentId) {
      composers = resolver({ agentId: input.agentId });
    }
    if (composers.length === 0) {
      composers = resolver({ focused: true });
    }
  } catch {
    return false;
  }
  const composer = composers[0];
  if (!composer) return false;

  const existing = Array.isArray(composer.attachments) ? composer.attachments : [];
  for (const entry of existing) {
    const rawText = entry?.item?.text;
    if (typeof rawText !== "string") continue;
    const prevParsed = parseMessageQuoteText(rawText);
    if (prevParsed && prevParsed.source === input.source && prevParsed.body === input.cleaned) {
      return true;
    }
  }

  const quoteNumber = nextMessageQuoteNumber(existing);
  const built = buildMessageQuoteAttachment({
    text: input.cleaned,
    source: input.source,
    quoteNumber,
  });
  if (!built) return false;

  const preview = buildMessageQuoteTitle(input.cleaned);
  const idHash = `${quoteNumber}-${input.cleaned.length}-${input.cleaned.charCodeAt(0) || 0}`;
  try {
    composer.addAttachment({
      sourceId: ATTACHLY_QUOTE_SOURCE_ID,
      item: {
        id: `attachly-quote-${idHash}`,
        identifier: `Quote #${quoteNumber} ·`,
        title: preview,
        subtitle: formatQuoteSubtitle(input.source),
        url: "https://paseo.sh/attachly/quote",
        text: built.attachment.text,
        resourceType: "quote",
      },
    });
    registerQuotedMessage({
      title: built.attachment.title,
      source: input.source,
      preview: input.cleaned,
    });
    return true;
  } catch {
    return false;
  }
}

export function addQuoteToLiveComposer(input: {
  text: string;
  source: MessageQuoteSource;
  agentId?: string;
  serverId?: string;
}): boolean {
  const cleaned = input.text.trim();
  if (!cleaned) return false;
  const target = pickLiveComposerTarget({ agentId: input.agentId, serverId: input.serverId });
  if (target) {
    target.onChangeAttachments((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      const attachment = buildMessageQuoteAttachment({
        text: cleaned,
        source: input.source,
        quoteNumber: nextMessageQuoteNumber(list),
      });
      if (!attachment) return list;
      const next = appendMessageQuoteAttachment(list, attachment);
      if (next !== list) {
        registerQuotedMessage({
          title: attachment.attachment.title,
          source: input.source,
          preview: cleaned,
        });
      }
      return next;
    });
    return true;
  }
  // Cold-start fallback when Composer mounted before Attachly loaded: attach via official client.composers().
  return addQuoteViaPluginComposer({
    cleaned,
    source: input.source,
    agentId: input.agentId,
  });
}

function getAgentAttachmentsCache(): Map<string, AgentAttachmentsCacheEntry> {
  const state = getState();
  if (!state.messageAttachmentsByAgent) {
    state.messageAttachmentsByAgent = new Map();
  }
  return state.messageAttachmentsByAgent;
}

export function setAgentMessageAttachmentsFetcher(
  fetcher: AgentMessageAttachmentsFetcher | null,
): void {
  getState().messageAttachmentsFetcher = fetcher;
}

function normalizeLookupText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function requestAgentMessageAttachments(
  agentId: string | null | undefined,
  expectedKey?: string | null,
): void {
  if (!agentId) return;
  const fetcher = getState().messageAttachmentsFetcher;
  if (!fetcher) return;

  const cache = getAgentAttachmentsCache();
  const existing = cache.get(agentId);
  const now = Date.now();
  const normalizedKey = expectedKey?.trim() || null;
  const isUnseenMessage = Boolean(
    normalizedKey && existing && !existing.attemptedKeys.has(normalizedKey),
  );
  if (
    existing &&
    (existing.inFlight || (!isUnseenMessage && now - existing.fetchedAt < AGENT_ATTACHMENT_CACHE_TTL_MS))
  ) {
    return;
  }

  if (cache.size >= MAX_CACHED_AGENTS && !existing) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey !== undefined) cache.delete(oldestKey);
  }

  const attemptedKeys = existing?.attemptedKeys ?? new Set<string>();
  if (normalizedKey) {
    attemptedKeys.add(normalizedKey);
  }

  const entry: AgentAttachmentsCacheEntry = {
    records: existing?.records ?? [],
    fetchedAt: existing?.fetchedAt ?? 0,
    inFlight: true,
    attemptedKeys,
  };
  cache.set(agentId, entry);

  void fetcher(agentId)
    .then((result) => {
      const state = getState();
      let metaChanged = false;
      for (const folderPath of result.folderPaths) {
        const trimmed = folderPath.trim();
        if (trimmed && !state.folderPaths.has(trimmed)) {
          state.folderPaths.add(trimmed);
          metaChanged = true;
        }
      }
      if (metaChanged) {
        persistFolders(state.folderPaths);
      }

      let quotesChanged = false;
      for (const rec of result.records) {
        if (rec.messageId) attemptedKeys.add(rec.messageId);
        if (rec.clientMessageId) attemptedKeys.add(rec.clientMessageId);
        if (rec.providerMessageId) attemptedKeys.add(rec.providerMessageId);
        for (const att of rec.attachments) {
          const parsed = parseMessageQuoteText(att.text);
          if (!parsed || !att.title.trim()) continue;
          const title = att.title.trim();
          const prev = state.quotedMessagesByTitle.get(title);
          const preview = parsed.body.slice(0, 240);
          if (!prev || prev.source !== parsed.source || prev.preview !== preview) {
            state.quotedMessagesByTitle.set(title, {
              title,
              source: parsed.source,
              preview,
            });
            quotesChanged = true;
          }
        }
      }
      if (quotesChanged) {
        persistQuotes(state.quotedMessagesByTitle);
      }

      cache.set(agentId, {
        records: result.records,
        fetchedAt: Date.now(),
        inFlight: false,
        attemptedKeys,
      });
      if (result.records.length > 0 || metaChanged || quotesChanged) {
        emit();
      }
    })
    .catch(() => {
      cache.set(agentId, {
        records: existing?.records ?? [],
        fetchedAt: Date.now(),
        inFlight: false,
        attemptedKeys,
      });
    });
}

export function lookupRecoveredUserMessage(input: {
  agentId?: string;
  itemId?: string;
  messageId?: string;
  timestamp?: number;
  message: string;
}): RecoveredMessageAttachmentsRecord | null {
  if (!input.agentId) return null;
  const entry = getAgentAttachmentsCache().get(input.agentId);
  if (!entry || entry.records.length === 0) return null;

  const ids = [input.messageId, input.itemId].filter(
    (v): v is string => typeof v === "string" && v.length > 0,
  );
  if (ids.length > 0) {
    for (const rec of entry.records) {
      if (
        (rec.messageId && ids.includes(rec.messageId)) ||
        (rec.clientMessageId && ids.includes(rec.clientMessageId)) ||
        (rec.providerMessageId && ids.includes(rec.providerMessageId))
      ) {
        return rec;
      }
    }
  }

  const normMsg = normalizeLookupText(input.message);
  if (typeof input.timestamp === "number" && Number.isFinite(input.timestamp)) {
    const byTs = entry.records.find(
      (rec) =>
        rec.timestampMs !== null &&
        Math.abs(rec.timestampMs - input.timestamp!) <= 2000 &&
        (normalizeLookupText(rec.displayText) === normMsg ||
          normalizeLookupText(rec.cleanText) === normMsg),
    );
    if (byTs) return byTs;
  }

  if (normMsg.length > 0) {
    const matches = entry.records.filter(
      (rec) =>
        normalizeLookupText(rec.displayText) === normMsg ||
        normalizeLookupText(rec.cleanText) === normMsg,
    );
    if (matches.length === 1) return matches[0]!;
  }
  return null;
}
