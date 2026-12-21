import {
  parseMessageQuoteText,
  type MessageQuoteSource,
  type WireTextAttachment,
} from "../shared/mentions";

const REGISTRY_KEY = Symbol.for("attachly.folderRegistry.v2");
const FOLDER_STORAGE_KEY = "attachly.attachedFolders.v1";
const QUOTE_STORAGE_KEY = "attachly.quotedMessages.v1";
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
