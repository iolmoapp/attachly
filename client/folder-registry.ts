const REGISTRY_KEY = Symbol.for("attachly.folderRegistry.v1");
const STORAGE_KEY = "attachly.attachedFolders.v1";
const MAX_STORED_FOLDERS = 200;

interface WebStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface AttachlyRegistryState {
  folderPaths: Set<string>;
  workspaceRootsByScopedKey: Map<string, string>;
  workspaceRootsById: Map<string, string>;
  iconUri: string | null;
  listeners: Set<() => void>;
  version: number;
}

function getSessionStorage(): WebStorageLike | null {
  try {
    const storage = (globalThis as unknown as { sessionStorage?: WebStorageLike }).sessionStorage;
    return storage && typeof storage.getItem === "function" && typeof storage.setItem === "function"
      ? storage
      : null;
  } catch {
    return null;
  }
}

function loadPersistedFolders(): string[] {
  const storage = getSessionStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string" && item.length > 0) : [];
  } catch {
    return [];
  }
}

function persistFolders(paths: ReadonlySet<string>): void {
  const storage = getSessionStorage();
  if (!storage) return;
  try {
    const list = Array.from(paths).slice(-MAX_STORED_FOLDERS);
    storage.setItem(STORAGE_KEY, JSON.stringify(list));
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
