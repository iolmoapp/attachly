export const WORKSPACE_FILE_DRAG_MIME = "application/x-paseo-workspace-file+json";

export function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

function trimTrailingSeparators(value: string): string {
  if (value === "/" || /^[a-zA-Z]:[\\/]?$/.test(value)) {
    return value;
  }
  return value.replace(/[\\/]+$/, "") || "/";
}

/**
 * Resolves a Files-tab entry path against its workspace root into a clean full path
 * without a trailing slash (so chip titles derived from basename stay non-empty).
 */
export function buildAbsoluteFolderPath(workspaceRoot: string, entryPath: string): string {
  const root = workspaceRoot.trim();
  const entry = entryPath.trim();
  if (!entry) return trimTrailingSeparators(root || "/");
  if (entry === "~" || entry.startsWith("~/") || isAbsolutePath(entry)) {
    return trimTrailingSeparators(entry);
  }
  if (!root) {
    return trimTrailingSeparators(entry);
  }

  const prefix = root.replace(/[\\/]+$/, "");
  const directory =
    isAbsolutePath(root) && !isAbsolutePath(prefix) ? root.slice(0, prefix.length + 1) : prefix;
  const segments = entry.split(/[\\/]+/).filter((segment) => segment.length > 0 && segment !== ".");
  if (segments.length === 0) {
    return trimTrailingSeparators(directory);
  }

  const separator = directory.includes("\\") ? "\\" : "/";
  const joined = prefix ? [prefix, ...segments].join(separator) : `${separator}${segments.join(separator)}`;
  return trimTrailingSeparators(joined);
}

export function folderDisplayName(folderPath: string): string {
  const trimmed = trimTrailingSeparators(folderPath.trim());
  if (!trimmed || trimmed === "/") return "/";
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

export function serializeFolderDragPayload(input: {
  serverId: string;
  workspaceId: string;
  folderPath: string;
}): string {
  return JSON.stringify({
    version: 1,
    serverId: input.serverId,
    workspaceId: input.workspaceId,
    attachment: {
      kind: "workspace_file",
      path: input.folderPath,
      selection: { kind: "whole_file" },
    },
  });
}
