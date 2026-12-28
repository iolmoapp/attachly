export const WORKSPACE_FILE_DRAG_MIME = "application/x-paseo-workspace-file+json";

export type WorkspaceFileSelection =
  | { kind: "whole_file" }
  | { kind: "line_range"; startLine: number; endLine: number };

export interface ParsedAssistantFileLinkTarget {
  path: string;
  selection: WorkspaceFileSelection;
  isDirectory: boolean;
}

const EXTERNAL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;
const SANDBOX_PREFIX_RE = /^sandbox:(\/(?!\/).*)$/i;
const HASH_LINE_RE = /^#?L(\d+)(?:C\d+)?(?:-L?(\d+)(?:C\d+)?)?$/i;
const COLON_LINE_RE = /^(.+?):(\d+)(?::\d+)?(?:-(\d+)(?::\d+)?)?$/;
const PAREN_LINE_RE = /^(.+?)\((\d+)(?:,\d+)?(?:-(\d+)(?:,\d+)?)?\)$/;
const WORDS_LINE_RE = /^(.+?)\s+lines?\s+(\d+)(?:-(\d+))?$/i;

export function isAbsolutePath(value: string): boolean {
  return value.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

function safeDecodeUriComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function isRootPath(value: string): boolean {
  const normalized = value.trim().replace(/\\/g, "/");
  return normalized === "/" || /^\/+$/.test(normalized) || /^[a-zA-Z]:\/+$/.test(normalized);
}

function normalizePosixPath(raw: string): string {
  const replaced = raw.trim().replace(/\\/g, "/");
  if (!replaced) return "";
  const winMatch = /^([a-zA-Z]:)\/(.*)$/.exec(replaced);
  const isUnc = replaced.startsWith("//");
  const isAbs = replaced.startsWith("/");
  const prefix = winMatch ? `${winMatch[1]}/` : isUnc ? "//" : isAbs ? "/" : "";
  const body = winMatch ? winMatch[2]! : isUnc ? replaced.slice(2) : isAbs ? replaced.slice(1) : replaced;
  const parts: string[] = [];
  for (const seg of body.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") {
      if (parts.length > 0 && parts[parts.length - 1] !== "..") {
        parts.pop();
      } else if (!prefix) {
        parts.push("..");
      }
      continue;
    }
    parts.push(seg);
  }
  const joined = `${prefix}${parts.join("/")}`;
  return joined || prefix || ".";
}

function makeLineSelection(startRaw?: string, endRaw?: string): WorkspaceFileSelection {
  if (!startRaw) return { kind: "whole_file" };
  const start = Number.parseInt(startRaw, 10);
  if (!Number.isFinite(start) || start <= 0) return { kind: "whole_file" };
  const end = endRaw ? Number.parseInt(endRaw, 10) : start;
  if (!Number.isFinite(end) || end < start) return { kind: "whole_file" };
  return { kind: "line_range", startLine: start, endLine: end };
}

function parseRawFileLocation(
  rawInput: string,
): { rawPath: string; selection: WorkspaceFileSelection; trailingSlash: boolean } | null {
  const trimmed = rawInput.trim().replace(/^['"`]/, "").replace(/['"`]$/, "");
  if (!trimmed || trimmed.startsWith("#")) return null;

  // Unwrap sandbox:/... links used by some harnesses.
  const sandboxMatch = SANDBOX_PREFIX_RE.exec(trimmed);
  const candidate = sandboxMatch?.[1] ?? trimmed;

  // Handle file:// URLs (with percent-encoded paths and #L4 / #L10-L20 hashes).
  if (/^file:/i.test(candidate)) {
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol !== "file:") return null;
      let pathname = safeDecodeUriComponent(parsed.pathname);
      if (/^\/[a-zA-Z]:[\\/]/.test(pathname)) {
        pathname = pathname.slice(1);
      }
      if (!pathname) return null;
      const hashMatch = parsed.hash ? HASH_LINE_RE.exec(parsed.hash) : null;
      const selection = hashMatch ? makeLineSelection(hashMatch[1], hashMatch[2]) : { kind: "whole_file" as const };
      // Also support inline :line inside file:// pathname if no #L hash was present.
      if (selection.kind === "whole_file") {
        const colon = COLON_LINE_RE.exec(pathname);
        if (colon?.[1] && colon[2]) {
          return {
            rawPath: colon[1].trim(),
            selection: makeLineSelection(colon[2], colon[3]),
            trailingSlash: false,
          };
        }
      }
      return {
        rawPath: pathname,
        selection,
        trailingSlash: pathname.length > 1 && /[\\/]$/.test(pathname),
      };
    } catch {
      return null;
    }
  }

  // Reject http:, https:, mailto:, paseo:, javascript:, data:, etc. (allow Windows drive C:\).
  if (EXTERNAL_SCHEME_RE.test(candidate) && !/^[a-zA-Z]:[\\/]/.test(candidate)) {
    return null;
  }

  // Split optional #L... hash fragment.
  const hashIdx = candidate.indexOf("#");
  let pathPart = hashIdx >= 0 ? candidate.slice(0, hashIdx) : candidate;
  const hashPart = hashIdx >= 0 ? candidate.slice(hashIdx) : "";
  if (!pathPart) return null;

  let selection: WorkspaceFileSelection = { kind: "whole_file" };
  if (hashPart) {
    const hashMatch = HASH_LINE_RE.exec(hashPart);
    if (!hashMatch) return null;
    selection = makeLineSelection(hashMatch[1], hashMatch[2]);
  }

  if (selection.kind === "whole_file") {
    const lineMatch =
      COLON_LINE_RE.exec(pathPart) ?? PAREN_LINE_RE.exec(pathPart) ?? WORDS_LINE_RE.exec(pathPart);
    if (lineMatch?.[1] && lineMatch[2]) {
      pathPart = lineMatch[1].trim();
      selection = makeLineSelection(lineMatch[2], lineMatch[3]);
    }
  }

  const decoded = safeDecodeUriComponent(pathPart).trim();
  if (!decoded || decoded.includes("?") || decoded.includes("://")) return null;
  return {
    rawPath: decoded,
    selection,
    trailingSlash: decoded.length > 1 && /[\\/]$/.test(decoded),
  };
}

function resolveAttachmentPathForWorkspace(
  rawPath: string,
  workspaceRoot: string,
  relativePathBase?: string,
): string {
  const cleanRoot = workspaceRoot.trim();
  const rootIsFsRoot = !cleanRoot || isRootPath(cleanRoot);

  if (rawPath === "~" || rawPath.startsWith("~/")) {
    return trimTrailingSeparators(rawPath);
  }

  if (isAbsolutePath(rawPath)) {
    const normTarget = normalizePosixPath(rawPath);
    if (!rootIsFsRoot) {
      const normRoot = normalizePosixPath(cleanRoot);
      const winDrive = /^[a-zA-Z]:\//.test(normRoot) || /^[a-zA-Z]:\//.test(normTarget);
      const prefix = normRoot.endsWith("/") ? normRoot : `${normRoot}/`;
      const matchesRoot = winDrive
        ? normTarget.toLowerCase().startsWith(prefix.toLowerCase())
        : normTarget.startsWith(prefix);
      if (matchesRoot) {
        const rel = normTarget.slice(prefix.length);
        if (rel) return rel;
      }
    }
    return trimTrailingSeparators(normTarget);
  }

  // Relative path: resolve against relativePathBase when present, or anchor at `/` when workspace is `/`.
  let rel = rawPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (relativePathBase?.trim()) {
    const base = relativePathBase.trim().replace(/\\/g, "/").replace(/\/+$/, "");
    if (base && base !== ".") {
      rel = normalizePosixPath(`${base}/${rel}`);
    }
  }
  if (cleanRoot && isRootPath(cleanRoot)) {
    return buildAbsoluteFolderPath(cleanRoot, rel);
  }
  const normalized = normalizePosixPath(rel);
  return trimTrailingSeparators(normalized.replace(/^\.\//, ""));
}

/**
 * Parses a Paseo assistant markdown file link (file://, sandbox:, absolute, relative, or
 * tooltip-resolved path, with optional #L4 / #L10-L20 / :4 / :10-20 line references) into a
 * native `workspace_file` drag attachment payload target. Returns null for external web links.
 */
export function parseAssistantFileLinkTarget(input: {
  url: string;
  href?: string;
  tooltipDestination?: string | null;
  workspaceRoot: string;
  relativePathBase?: string;
}): ParsedAssistantFileLinkTarget | null {
  const fromUrl = parseRawFileLocation(input.url);
  const fromHref = !fromUrl && input.href ? parseRawFileLocation(input.href) : null;
  const direct = fromUrl ?? fromHref;

  // If Paseo's `useFileLink` resolved an ambiguous bare filename on hover (tooltipDestination),
  // prefer the resolved path while keeping absolute/explicit file:// paths intact under root `/`.
  const fromTooltip = input.tooltipDestination ? parseRawFileLocation(input.tooltipDestination) : null;
  if (!direct && !fromTooltip) return null;

  let chosen = direct ?? fromTooltip!;
  if (
    fromTooltip &&
    direct &&
    !isAbsolutePath(direct.rawPath) &&
    !direct.rawPath.startsWith("~/") &&
    fromTooltip.rawPath.includes("/") &&
    fromTooltip.rawPath !== direct.rawPath
  ) {
    chosen = {
      rawPath: fromTooltip.rawPath,
      selection: direct.selection.kind === "line_range" ? direct.selection : fromTooltip.selection,
      trailingSlash: direct.trailingSlash || fromTooltip.trailingSlash,
    };
  }

  const resolvedPath = resolveAttachmentPathForWorkspace(
    chosen.rawPath,
    input.workspaceRoot,
    input.relativePathBase,
  );
  if (!resolvedPath || resolvedPath === ".") return null;

  return {
    path: resolvedPath,
    selection: chosen.selection,
    isDirectory: chosen.trailingSlash && chosen.selection.kind === "whole_file",
  };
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

export function serializeWorkspaceFileDragPayload(input: {
  serverId: string;
  workspaceId: string;
  path: string;
  selection?: WorkspaceFileSelection;
}): string {
  return JSON.stringify({
    version: 1,
    serverId: input.serverId,
    workspaceId: input.workspaceId,
    attachment: {
      kind: "workspace_file",
      path: input.path,
      selection: input.selection ?? { kind: "whole_file" },
    },
  });
}

export function serializeFolderDragPayload(input: {
  serverId: string;
  workspaceId: string;
  folderPath: string;
}): string {
  return serializeWorkspaceFileDragPayload({
    serverId: input.serverId,
    workspaceId: input.workspaceId,
    path: input.folderPath,
    selection: { kind: "whole_file" },
  });
}

export interface ParsedWorkspaceFileDragPayload {
  serverId?: string;
  workspaceId?: string;
  path: string;
  selection: WorkspaceFileSelection;
}

/** Parses Attachly / Paseo v1 HTML5 workspace-file drag JSON (`application/x-paseo-workspace-file+json`). */
export function parseWorkspaceFileDragPayload(raw: string): ParsedWorkspaceFileDragPayload | null {
  if (!raw || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const rec = parsed as Record<string, unknown>;
  const att =
    rec.attachment && typeof rec.attachment === "object"
      ? (rec.attachment as Record<string, unknown>)
      : null;
  const rawPath =
    (typeof att?.path === "string" && att.path.trim()) ||
    (typeof rec.path === "string" && rec.path.trim()) ||
    "";
  if (!rawPath) return null;

  const rawSel =
    (att?.selection && typeof att.selection === "object"
      ? (att.selection as Record<string, unknown>)
      : null) ??
    (rec.selection && typeof rec.selection === "object"
      ? (rec.selection as Record<string, unknown>)
      : null);

  let selection: WorkspaceFileSelection = { kind: "whole_file" };
  if (
    rawSel?.kind === "line_range" &&
    typeof rawSel.startLine === "number" &&
    Number.isInteger(rawSel.startLine) &&
    rawSel.startLine > 0 &&
    typeof rawSel.endLine === "number" &&
    Number.isInteger(rawSel.endLine) &&
    rawSel.endLine >= rawSel.startLine
  ) {
    selection = { kind: "line_range", startLine: rawSel.startLine, endLine: rawSel.endLine };
  }

  return {
    ...(typeof rec.serverId === "string" && rec.serverId ? { serverId: rec.serverId } : {}),
    ...(typeof rec.workspaceId === "string" && rec.workspaceId
      ? { workspaceId: rec.workspaceId }
      : {}),
    path: rawPath,
    selection,
  };
}
