import type { MessageQuoteSource } from "../shared/mentions";

const REGISTRY_KEY = Symbol.for("attachly.folderRegistry.v2");
const FOLDER_STORAGE_KEY = "attachly.attachedFolders.v1";
const QUOTE_STORAGE_KEY = "attachly.quotedMessages.v1";
const MAX_STORED_ENTRIES = 200;

interface WebStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface QuotedMessageMeta {
  title: string;
  source: MessageQuoteSource;
  preview: string;
}

interface AttachlyRegistryState {
  folderPaths: Set<string>;
  quotedMessagesByTitle: Map<string, QuotedMessageMeta>;
  workspaceRootsByScopedKey: Map<string, string>;
  workspaceRootsById: Map<string, string>;
  iconUri: string | null;
  listeners: Set<() => void>;
  version: number;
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
