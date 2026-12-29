export interface MentionRange {
  start: number;
  end: number;
  query: string;
}

export interface MatchRange {
  start: number;
  end: number;
}

export type AttachmentAutocompleteIcon = "file" | "directory" | "plugin";

export type PillTone = "file" | "directory" | "quote" | "plugin";

export type MessageQuoteSource = "assistant" | "user" | "message";

export type PathReferenceKind = "app" | "folder" | "file" | "item";

export type PaseoTabRefKind = "agent" | "terminal" | "browser" | "workspace" | "commit";

export interface PathReferenceAgentAttachment {
  kind: "agent_attachment";
  attachment: {
    type: "text";
    mimeType: "text/plain";
    title: string;
    text: string;
  };
}

export interface PaseoTabAgentAttachment {
  kind: "agent_attachment";
  attachment: {
    type: "text";
    mimeType: "text/plain";
    title: string;
    text: string;
  };
}

export interface ParsedPaseoTabRef {
  kind: PaseoTabRefKind;
  id: string;
  parentAgentId?: string;
  title?: string;
}

export interface ParsedDraggableTabTarget {
  kind: PaseoTabRefKind | "file";
  id: string;
  parentAgentId?: string;
  title?: string;
}

export interface MessageQuoteAgentAttachment {
  kind: "agent_attachment";
  attachment: {
    type: "text";
    mimeType: "text/plain";
    title: string;
    text: string;
  };
}

export interface AttachmentMentionItem {
  id: string;
  index: number;
  label: string;
  detail: string;
  tag?: string;
  icon: AttachmentAutocompleteIcon;
  tone: PillTone;
  insertToken: string;
  pillTooltip?: string;
  searchFields: readonly string[];
}

export interface AttachmentAutocompleteOption {
  id: string;
  label: string;
  icon: AttachmentAutocompleteIcon;
  labelMatches?: readonly MatchRange[];
  description?: string;
  tag?: string;
  insertToken: string;
}

export interface PillDescriptor {
  rawToken: string;
  displayLabel: string;
  tone: PillTone;
  tooltip?: string;
}

export interface PillRange {
  start: number;
  end: number;
  rawToken: string;
  displayLabel: string;
  tone: PillTone;
  tooltip?: string;
}

export type TextSegment =
  | { kind: "text"; text: string; start: number; end: number }
  | {
      kind: "pill";
      start: number;
      end: number;
      rawToken: string;
      displayLabel: string;
      tone: PillTone;
      tooltip?: string;
    };

export interface WireTextAttachment {
  type: "text";
  mimeType: "text/plain";
  title: string;
  text: string;
}

const INVALID_SLASH_QUERY_CHARS = /[/\s\n\r\t"']/;
const INVALID_MENTION_QUERY_CHARS = /[\s\n\r\t"'<>]/;
const QUOTED_MESSAGE_PREFIX_RE =
  /^Quoted from (assistant message|user message|conversation)(?: \(@(quote-\d+)\))?:\n([\s\S]+)$/;
const WORKSPACE_FILE_BLOCK_RE = /^Workspace file: (.+?)(?:\nLines: (\d+)-(\d+))?$/;
const PATH_REF_BLOCK_RE = /^Path reference \((app|folder|file|item)\): (.+)$/;
const PASEO_TAB_REF_RE =
  /^Paseo (agent|terminal|browser|workspace|commit) reference:\n(?:Agent|Terminal|Browser|Workspace|Commit) (?:ID|SHA): ([^\n]+)(?:\nParent Agent ID: ([^\n]+))?(?:\nTitle: ([^\n]+))?$/;
const LEADING_CHAT_HISTORY_SUMMARY_RE =
  /^(?:\s*<chat-history-summary>[\s\S]*?<\/chat-history-summary>\s*)+/;
const PROMPT_ATTACHMENT_BOUNDARY_RE =
  /(?:^|\n{1,2})(?=Workspace file: |Path reference \((?:app|folder|file|item)\): |Paseo (?:agent|terminal|browser|workspace|commit) reference:\n|Quoted from (?:assistant message|user message|conversation)(?: \(@quote-\d+\))?:\n)/g;
const MAX_QUOTE_TITLE_LENGTH = 28;
const MAC_PACKAGE_EXT_RE =
  /\.(?:app|bundle|framework|pkg|prefpane|xcodeproj|xcworkspace|rtfd|pages|numbers|key|plugin|kext|qlgenerator|saver|xpc|playground|wdgt)$/i;

function formatLineRangeSuffix(startLine: number, endLine: number): string {
  return startLine === endLine ? `:${startLine}` : `:${startLine}-${endLine}`;
}

export function stripLeadingChatHistorySummaries(text: string): string {
  return text.replace(LEADING_CHAT_HISTORY_SUMMARY_RE, "").trim();
}

/** Mirrors Paseo's slash-command detector so `/` menus keep full priority over `@`. */
export function hasActiveSlashCommand(text: string, cursorIndex: number): boolean {
  const clamped = Math.max(0, Math.min(cursorIndex, text.length));
  const beforeCursor = text.slice(0, clamped);
  for (
    let slashIndex = beforeCursor.lastIndexOf("/");
    slashIndex >= 0;
    slashIndex = slashIndex === 0 ? -1 : beforeCursor.lastIndexOf("/", slashIndex - 1)
  ) {
    const prev = slashIndex > 0 ? text[slashIndex - 1] : "";
    if (slashIndex > 0 && !/\s/.test(prev ?? "")) {
      continue;
    }
    const query = beforeCursor.slice(slashIndex + 1);
    if (INVALID_SLASH_QUERY_CHARS.test(query)) {
      continue;
    }
    return true;
  }
  return false;
}

/** Mirrors Paseo's `@` mention detector, skipping email local-parts and active `/` commands. */
export function findActiveAtMention(text: string, cursorIndex: number): MentionRange | null {
  if (hasActiveSlashCommand(text, cursorIndex)) {
    return null;
  }
  const clamped = Math.max(0, Math.min(cursorIndex, text.length));
  const beforeCursor = text.slice(0, clamped);

  for (
    let atIndex = beforeCursor.lastIndexOf("@");
    atIndex >= 0;
    atIndex = atIndex === 0 ? -1 : beforeCursor.lastIndexOf("@", atIndex - 1)
  ) {
    if (atIndex > 0 && /[\w+]/.test(beforeCursor[atIndex - 1] ?? "")) {
      continue;
    }
    const query = beforeCursor.slice(atIndex + 1);
    if (INVALID_MENTION_QUERY_CHARS.test(query)) {
      continue;
    }
    return {
      start: atIndex,
      end: clamped,
      query,
    };
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function baseNameOf(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  if (!trimmed) return path || "/";
  const parts = trimmed.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? trimmed;
}

function extensionBadge(fileName: string): string | undefined {
  const base = baseNameOf(fileName);
  const dot = base.lastIndexOf(".");
  if (dot <= 0 || dot === base.length - 1) return undefined;
  const ext = base.slice(dot + 1).toUpperCase();
  return ext.length <= 6 ? ext : undefined;
}

export function formatAtTag(raw: string): string {
  const trimmed = raw.trim();
  if (/[\s"'<>]/.test(trimmed)) {
    return `@"${trimmed.replace(/"/g, '\\"')}"`;
  }
  return `@${trimmed}`;
}

export function stripQuotesFromAtToken(rawToken: string): string {
  if (rawToken.startsWith('@"') && rawToken.endsWith('"') && rawToken.length >= 3) {
    return `@${rawToken.slice(2, -1).replace(/\\"/g, '"')}`;
  }
  return rawToken;
}

export function buildMessageQuoteTitle(rawText: string, maxLen = MAX_QUOTE_TITLE_LENGTH): string {
  const normalized = rawText.replace(/\s+/g, " ").replace(/"/g, "'").trim();
  if (!normalized) return "Selected text";
  if (normalized.length <= maxLen) return normalized;
  const sliced = normalized.slice(0, maxLen - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(maxLen * 0.55) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.trimEnd()}…`;
}

export function formatQuoteSubtitle(source: MessageQuoteSource): string {
  if (source === "assistant") return "Assistant quote";
  if (source === "user") return "User quote";
  return "Quote";
}

export function parseMessageQuoteText(
  text: string,
): { source: MessageQuoteSource; body: string; quoteRef: string | null } | null {
  const match = QUOTED_MESSAGE_PREFIX_RE.exec(text);
  if (!match) return null;
  const label = match[1];
  const quoteRef = match[2] ?? null;
  const body = match[3] ?? "";
  const source: MessageQuoteSource =
    label === "assistant message" ? "assistant" : label === "user message" ? "user" : "message";
  return { source, body, quoteRef };
}

export function nextMessageQuoteNumber(current: readonly unknown[]): number {
  let maxNum = 0;
  let quoteCount = 0;
  for (const candidate of current) {
    const rec = asRecord(candidate);
    if (!rec) continue;
    let rawText: string | null = null;
    if (rec.kind === "agent_attachment") {
      const wire = asRecord(rec.attachment);
      if (wire?.type === "text" && typeof wire.text === "string") rawText = wire.text;
    } else if (rec.kind === "plugin_resource") {
      const item = asRecord(rec.item);
      if (typeof item?.text === "string") rawText = item.text;
    } else if (rec.type === "text" && typeof rec.text === "string") {
      rawText = rec.text;
    } else {
      // Also support PluginComposerAttachment ({ sourceId, item: { text } }) from client.composers().
      const item = asRecord(rec.item);
      if (typeof item?.text === "string") rawText = item.text;
    }
    if (!rawText) continue;
    const parsed = parseMessageQuoteText(rawText);
    if (!parsed) continue;
    quoteCount += 1;
    if (parsed.quoteRef) {
      const m = /^quote-(\d+)$/.exec(parsed.quoteRef);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > maxNum) maxNum = n;
      }
    }
  }
  return Math.max(maxNum, quoteCount) + 1;
}

export function buildMessageQuoteAttachment(input: {
  text: string;
  source: MessageQuoteSource;
  quoteNumber?: number;
}): MessageQuoteAgentAttachment | null {
  const cleaned = input.text.trim();
  if (!cleaned) return null;
  const num =
    typeof input.quoteNumber === "number" && Number.isInteger(input.quoteNumber) && input.quoteNumber > 0
      ? input.quoteNumber
      : 1;
  const quoteRef = `quote-${num}`;
  const header =
    input.source === "assistant"
      ? `Quoted from assistant message (@${quoteRef}):`
      : input.source === "user"
        ? `Quoted from user message (@${quoteRef}):`
        : `Quoted from conversation (@${quoteRef}):`;
  const preview = buildMessageQuoteTitle(cleaned);
  return {
    kind: "agent_attachment",
    attachment: {
      type: "text",
      mimeType: "text/plain",
      title: `Quote #${num} · ${preview}`,
      text: `${header}\n${cleaned}`,
    },
  };
}

export function appendMessageQuoteAttachment<T>(
  current: readonly T[],
  next: MessageQuoteAgentAttachment,
): T[] {
  const nextParsed = parseMessageQuoteText(next.attachment.text);
  const duplicate = current.some((candidate) => {
    const rec = asRecord(candidate);
    if (!rec) return false;
    let rawText: string | null = null;
    if (rec.kind === "agent_attachment") {
      const wire = asRecord(rec.attachment);
      if (wire?.type === "text" && typeof wire.text === "string") rawText = wire.text;
    } else if (rec.kind === "plugin_resource") {
      const item = asRecord(rec.item);
      if (typeof item?.text === "string") rawText = item.text;
    }
    if (!rawText) return false;
    if (rawText === next.attachment.text) return true;
    if (!nextParsed) return false;
    const prevParsed = parseMessageQuoteText(rawText);
    return Boolean(prevParsed && prevParsed.source === nextParsed.source && prevParsed.body === nextParsed.body);
  });
  if (duplicate) return current as T[];
  return [...current, next as unknown as T];
}

export function isMacAppBundlePath(rawPath: string): boolean {
  const clean = rawPath.trim().replace(/[\\/]+$/, "");
  return MAC_PACKAGE_EXT_RE.test(clean);
}

export function parsePathReferenceText(
  text: string,
): { kind: PathReferenceKind; path: string } | null {
  const match = PATH_REF_BLOCK_RE.exec(text.trim());
  if (!match?.[1] || !match[2]) return null;
  const kind = match[1] as PathReferenceKind;
  const refPath = match[2].trim();
  if (!refPath) return null;
  return { kind, path: refPath };
}

export function buildPathReferenceAttachment(input: {
  path: string;
  kind: PathReferenceKind;
  title?: string;
}): PathReferenceAgentAttachment | null {
  const cleanPath = input.path.trim().replace(/(?!^[\\/]$)[\\/]+$/, "");
  if (!cleanPath) return null;
  const title = input.title?.trim() || baseNameOf(cleanPath);
  return {
    kind: "agent_attachment",
    attachment: {
      type: "text",
      mimeType: "text/plain",
      title,
      text: `Path reference (${input.kind}): ${cleanPath}`,
    },
  };
}

export function appendPathReferenceAttachment<T>(
  current: readonly T[],
  next: PathReferenceAgentAttachment,
): T[] {
  const nextParsed = parsePathReferenceText(next.attachment.text);
  const duplicate = current.some((candidate) => {
    const rec = asRecord(candidate);
    if (!rec || rec.kind !== "agent_attachment") return false;
    const wire = asRecord(rec.attachment);
    if (wire?.type !== "text" || typeof wire.text !== "string") return false;
    if (wire.text === next.attachment.text) return true;
    if (!nextParsed) return false;
    const prevParsed = parsePathReferenceText(wire.text);
    return Boolean(prevParsed && prevParsed.path === nextParsed.path);
  });
  if (duplicate) return current as T[];
  return [...current, next as unknown as T];
}

export function formatPaseoTabKindLabel(kind: PaseoTabRefKind): string {
  switch (kind) {
    case "agent":
      return "Agent";
    case "terminal":
      return "Terminal";
    case "browser":
      return "Browser";
    case "workspace":
      return "Workspace";
    case "commit":
      return "Commit";
  }
}

export function formatPaseoTabSubtitle(ref: ParsedPaseoTabRef): string {
  const shortId = ref.kind === "commit" ? ref.id.slice(0, 10) : ref.id;
  return `${ref.kind} · ${shortId}`;
}

export function parsePaseoTabReferenceText(text: string): ParsedPaseoTabRef | null {
  const match = PASEO_TAB_REF_RE.exec(text.trim());
  if (!match?.[1] || !match[2]) return null;
  const kind = match[1] as PaseoTabRefKind;
  const id = match[2].trim();
  if (!id) return null;
  const parentAgentId = match[3]?.trim() || undefined;
  const title = match[4]?.trim() || undefined;
  return {
    kind,
    id,
    ...(parentAgentId ? { parentAgentId } : {}),
    ...(title ? { title } : {}),
  };
}

export function buildPaseoTabAttachment(input: {
  kind: PaseoTabRefKind;
  id: string;
  title?: string;
  parentAgentId?: string;
}): PaseoTabAgentAttachment | null {
  const id = input.id.trim();
  if (!id) return null;
  const cleanTitle = input.title?.replace(/\s+/g, " ").trim() || "";
  const kindLabel = formatPaseoTabKindLabel(input.kind);
  const shortId = input.kind === "commit" ? id.slice(0, 8) : id.length > 16 ? `${id.slice(0, 12)}…` : id;
  const displayTitle = cleanTitle ? `${kindLabel} · ${cleanTitle.slice(0, 48)}` : `${kindLabel} · ${shortId}`;
  const idField =
    input.kind === "commit" ? "Commit SHA" : `${kindLabel} ID`;
  const lines = [
    `Paseo ${input.kind} reference:`,
    `${idField}: ${id}`,
    ...(input.parentAgentId?.trim() ? [`Parent Agent ID: ${input.parentAgentId.trim()}`] : []),
    ...(cleanTitle ? [`Title: ${cleanTitle}`] : []),
  ];
  return {
    kind: "agent_attachment",
    attachment: {
      type: "text",
      mimeType: "text/plain",
      title: displayTitle,
      text: lines.join("\n"),
    },
  };
}

export function appendPaseoTabAttachment<T>(
  current: readonly T[],
  next: PaseoTabAgentAttachment,
): T[] {
  const nextParsed = parsePaseoTabReferenceText(next.attachment.text);
  const duplicate = current.some((candidate) => {
    const rec = asRecord(candidate);
    if (!rec || rec.kind !== "agent_attachment") return false;
    const wire = asRecord(rec.attachment);
    if (wire?.type !== "text" || typeof wire.text !== "string") return false;
    if (wire.text === next.attachment.text) return true;
    if (!nextParsed) return false;
    const prevParsed = parsePaseoTabReferenceText(wire.text);
    return Boolean(prevParsed && prevParsed.kind === nextParsed.kind && prevParsed.id === nextParsed.id);
  });
  if (duplicate) return current as T[];
  return [...current, next as unknown as T];
}

/**
 * Parses Paseo's deterministic topbar tab `data-testid` (`workspace-tab-<id>`).
 * Mirrors Paseo's `buildDeterministicWorkspaceTabId`.
 */
export function parseWorkspaceTabTestId(
  testId: string,
  title?: string,
): ParsedDraggableTabTarget | null {
  const prefix = "workspace-tab-";
  if (!testId.startsWith(prefix)) return null;
  const body = testId.slice(prefix.length);
  if (!body || body.startsWith("modified-") || body.startsWith("tooltip-") || body.startsWith("close-")) {
    return null;
  }
  const cleanTitle = title?.replace(/\s+/g, " ").trim() || undefined;
  if (body.startsWith("agent_")) {
    const id = body.slice("agent_".length);
    return id ? { kind: "agent", id, ...(cleanTitle ? { title: cleanTitle } : {}) } : null;
  }
  if (body.startsWith("terminal_")) {
    const id = body.slice("terminal_".length);
    return id ? { kind: "terminal", id, ...(cleanTitle ? { title: cleanTitle } : {}) } : null;
  }
  if (body.startsWith("browser_")) {
    const id = body.slice("browser_".length);
    return id ? { kind: "browser", id, ...(cleanTitle ? { title: cleanTitle } : {}) } : null;
  }
  if (body.startsWith("provider_subagent_")) {
    // Format: provider_subagent_<len1>_<parentAgentId>_<len2>_<subagentId>
    const rest = body.slice("provider_subagent_".length);
    const firstSep = rest.indexOf("_");
    if (firstSep > 0) {
      const len1 = Number.parseInt(rest.slice(0, firstSep), 10);
      if (Number.isFinite(len1) && len1 > 0) {
        const parentAgentId = rest.slice(firstSep + 1, firstSep + 1 + len1);
        const afterParent = rest.slice(firstSep + 1 + len1 + 1);
        const secondSep = afterParent.indexOf("_");
        if (secondSep > 0) {
          const len2 = Number.parseInt(afterParent.slice(0, secondSep), 10);
          if (Number.isFinite(len2) && len2 > 0) {
            const subagentId = afterParent.slice(secondSep + 1, secondSep + 1 + len2);
            if (subagentId) {
              return {
                kind: "agent",
                id: subagentId,
                ...(parentAgentId ? { parentAgentId } : {}),
                ...(cleanTitle ? { title: cleanTitle } : {}),
              };
            }
          }
        }
      }
    }
    return null;
  }
  if (body.startsWith("commit_diff_")) {
    const sha = body.slice("commit_diff_".length);
    return sha ? { kind: "commit", id: sha, ...(cleanTitle ? { title: cleanTitle } : {}) } : null;
  }
  if (body.startsWith("setup_")) {
    const wsId = body.slice("setup_".length);
    return wsId ? { kind: "workspace", id: wsId, ...(cleanTitle ? { title: cleanTitle } : {}) } : null;
  }
  if (body.startsWith("file_")) {
    const filePath = body.slice("file_".length);
    return filePath ? { kind: "file", id: filePath, ...(cleanTitle ? { title: cleanTitle } : {}) } : null;
  }
  return null;
}

/** Parses Sidebarly's `data-sidebarly-drag-key` values (`agent:<id>`, `terminal:<id>`, `browser:<id>`). */
export function parseSidebarlyDragKey(
  dragKey: string,
  title?: string,
): ParsedDraggableTabTarget | null {
  const cleanTitle = title?.replace(/\s+/g, " ").trim() || undefined;
  if (dragKey.startsWith("agent:")) {
    const id = dragKey.slice("agent:".length);
    return id ? { kind: "agent", id, ...(cleanTitle ? { title: cleanTitle } : {}) } : null;
  }
  if (dragKey.startsWith("terminal:")) {
    const id = dragKey.slice("terminal:".length);
    return id ? { kind: "terminal", id, ...(cleanTitle ? { title: cleanTitle } : {}) } : null;
  }
  if (dragKey.startsWith("browser:")) {
    const id = dragKey.slice("browser:".length);
    return id ? { kind: "browser", id, ...(cleanTitle ? { title: cleanTitle } : {}) } : null;
  }
  return null;
}

function parseSinglePromptAttachmentBlock(block: string): WireTextAttachment | null {
  const trimmed = block.trim();
  if (!trimmed) return null;
  const quote = parseMessageQuoteText(trimmed);
  if (quote) {
    const preview = buildMessageQuoteTitle(quote.body);
    const numMatch = quote.quoteRef ? /^quote-(\d+)$/.exec(quote.quoteRef) : null;
    const title = numMatch ? `Quote #${numMatch[1]} · ${preview}` : preview;
    return {
      type: "text",
      mimeType: "text/plain",
      title,
      text: trimmed,
    };
  }
  const pathRef = parsePathReferenceText(trimmed);
  if (pathRef) {
    return {
      type: "text",
      mimeType: "text/plain",
      title: baseNameOf(pathRef.path),
      text: trimmed,
    };
  }
  const tabRef = parsePaseoTabReferenceText(trimmed);
  if (tabRef) {
    const built = buildPaseoTabAttachment(tabRef);
    return built
      ? {
          type: "text",
          mimeType: "text/plain",
          title: built.attachment.title,
          text: trimmed,
        }
      : null;
  }
  const wsMatch = WORKSPACE_FILE_BLOCK_RE.exec(trimmed);
  if (wsMatch?.[1]) {
    const wsPath = wsMatch[1].trim();
    if (!wsPath) return null;
    return {
      type: "text",
      mimeType: "text/plain",
      title: baseNameOf(wsPath),
      text: trimmed,
    };
  }
  return null;
}

/**
 * Parses Paseo's `\n`- or `\n\n`-delimited text attachment blocks (workspace files/folders and message quotes)
 * from a prompt suffix while preserving multi-paragraph quote bodies containing internal blank lines.
 */
export function parsePromptTextAttachmentSuffix(suffix: string): WireTextAttachment[] {
  const trimmed = suffix.trim();
  if (!trimmed) return [];

  const boundaries: Array<{ matchIndex: number; blockStart: number }> = [];
  PROMPT_ATTACHMENT_BOUNDARY_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROMPT_ATTACHMENT_BOUNDARY_RE.exec(trimmed)) !== null) {
    const blockStart = match.index + match[0].length;
    boundaries.push({ matchIndex: match.index, blockStart });
    PROMPT_ATTACHMENT_BOUNDARY_RE.lastIndex = blockStart + 1;
  }
  if (boundaries.length === 0 || boundaries[0]!.blockStart !== 0) {
    return [];
  }

  const attachments: WireTextAttachment[] = [];
  for (let i = 0; i < boundaries.length; i += 1) {
    const start = boundaries[i]!.blockStart;
    const end = i + 1 < boundaries.length ? boundaries[i + 1]!.matchIndex : trimmed.length;
    const rawBlock = trimmed.slice(start, end).trim();
    const parsed = parseSinglePromptAttachmentBlock(rawBlock);
    if (!parsed) return [];
    attachments.push(parsed);
  }
  return attachments;
}

/**
 * Extracts text attachments persisted inside Paseo's `providerPromptText` beyond the clean `displayText`.
 * Strips any leading `<chat-history-summary>` block prepended by a harness switch first so the
 * first message of a new harness segment recovers its workspace-file, folder, and quote chips.
 */
export function extractPromptTextAttachments(
  displayText: string,
  providerPromptText: string | null | undefined,
): WireTextAttachment[] {
  if (!providerPromptText) return [];
  const clean = stripLeadingChatHistorySummaries(displayText);
  const full = stripLeadingChatHistorySummaries(providerPromptText);
  if (!full || full === clean) return [];

  if (!clean) {
    return parsePromptTextAttachmentSuffix(full);
  }
  if (!full.startsWith(clean)) return [];
  const rest = full.slice(clean.length);
  // Paseo <=0.22 joined text attachments with `\n\n`; Paseo 0.23+ may use a single `\n`.
  if (!rest.startsWith("\n") && !rest.startsWith("\r\n")) return [];
  return parsePromptTextAttachmentSuffix(rest);
}

/**
 * Splits trailing flattened Paseo text attachment blocks (`Workspace file:` / `Quoted from ...`)
 * off a user message string when `providerPromptText` was not separated (e.g. legacy forks/imports).
 */
export function splitFlattenedPromptAttachments(rawText: string): {
  cleanText: string;
  attachments: WireTextAttachment[];
} | null {
  const full = stripLeadingChatHistorySummaries(rawText);
  if (!full) return null;

  PROMPT_ATTACHMENT_BOUNDARY_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = PROMPT_ATTACHMENT_BOUNDARY_RE.exec(full)) !== null) {
    const blockStart = match.index + match[0].length;
    const suffix = full.slice(blockStart);
    const attachments = parsePromptTextAttachmentSuffix(suffix);
    if (attachments.length > 0) {
      return {
        cleanText: full.slice(0, match.index).trimEnd(),
        attachments,
      };
    }
    PROMPT_ATTACHMENT_BOUNDARY_RE.lastIndex = blockStart + 1;
  }
  return null;
}

export function extractWorkspacePathFromAttachment(wire: Record<string, unknown>): string | null {
  if (wire.type !== "text" || typeof wire.text !== "string") return null;
  const match = WORKSPACE_FILE_BLOCK_RE.exec(wire.text.trim());
  return match?.[1]?.trim() || null;
}

export function parseWorkspaceFileWireAttachment(
  wire: Record<string, unknown>,
): { path: string; startLine?: number; endLine?: number; subtitle: string } | null {
  if (wire.type !== "text" || typeof wire.text !== "string") return null;
  const match = WORKSPACE_FILE_BLOCK_RE.exec(wire.text.trim());
  const wsPath = match?.[1]?.trim();
  if (!wsPath) return null;
  const startLine = match?.[2] ? Number.parseInt(match[2], 10) : undefined;
  const endLine = match?.[3] ? Number.parseInt(match[3], 10) : undefined;
  if (
    startLine !== undefined &&
    endLine !== undefined &&
    Number.isFinite(startLine) &&
    Number.isFinite(endLine) &&
    startLine > 0 &&
    endLine >= startLine
  ) {
    const rangeText = startLine === endLine ? `${startLine}` : `${startLine}-${endLine}`;
    return { path: wsPath, startLine, endLine, subtitle: `${wsPath} · ${rangeText}` };
  }
  return { path: wsPath, subtitle: wsPath };
}

interface RawAttachmentEntry {
  id: string;
  index: number;
  label: string;
  detail: string;
  disambiguationPath?: string;
  fixedInsertToken?: string;
  pillTooltip?: string;
  tag?: string;
  icon: AttachmentAutocompleteIcon;
  tone: PillTone;
  searchFields: string[];
}

function describeWireAgentAttachment(
  wire: Record<string, unknown>,
  num: number,
  counters: { images: number; quotes: number },
  folderPaths: ReadonlySet<string>,
): RawAttachmentEntry {
  const wireType = stringOrEmpty(wire.type);
  if (wireType === "uploaded_file") {
    const fileName = stringOrEmpty(wire.fileName) || `File ${num}`;
    const isImg = wire.role === "image";
    if (isImg) counters.images += 1;
    return {
      id: `restored-file:${stringOrEmpty(wire.id) || num}`,
      index: num,
      label: fileName,
      detail: `#${num} · ${isImg ? "Image" : "File"}`,
      tag: extensionBadge(fileName) ?? (isImg ? "Image" : "File"),
      icon: "file",
      tone: "file",
      searchFields: [fileName, stringOrEmpty(wire.path), `#${num}`, String(num)],
    };
  }
  if (wireType === "text") {
    const text = stringOrEmpty(wire.text);
    const quote = parseMessageQuoteText(text);
    if (quote) {
      counters.quotes += 1;
      const quoteRef = quote.quoteRef ?? `quote-${counters.quotes}`;
      const numMatch = /^quote-(\d+)$/.exec(quoteRef);
      const quoteNum = numMatch ? numMatch[1]! : String(counters.quotes);
      const preview = buildMessageQuoteTitle(quote.body);
      const title = stringOrEmpty(wire.title) || `Quote #${quoteNum} · ${preview}`;
      const subtitle = formatQuoteSubtitle(quote.source);
      const tooltipPreview = quote.body.replace(/\s+/g, " ").trim().slice(0, 180);
      return {
        id: `quote:${quoteRef}:${num}`,
        index: num,
        label: title,
        detail: `#${num} · ${subtitle}`,
        fixedInsertToken: `@${quoteRef}`,
        pillTooltip: `${subtitle}: ${tooltipPreview}`,
        tag: "Quote",
        icon: "file",
        tone: "quote",
        searchFields: [
          quoteRef,
          `quote #${quoteNum}`,
          title,
          quote.body.slice(0, 160),
          "quote",
          subtitle,
          quote.source,
          `#${num}`,
          String(num),
        ],
      };
    }

    const pathRef = parsePathReferenceText(text);
    if (pathRef) {
      const label = stringOrEmpty(wire.title) || baseNameOf(pathRef.path);
      const isFolder = pathRef.kind === "folder";
      const tag =
        pathRef.kind === "app"
          ? "App"
          : pathRef.kind === "folder"
            ? "Folder"
            : extensionBadge(label) ?? "Path";
      return {
        id: `path-ref:${pathRef.kind}:${num}`,
        index: num,
        label,
        detail: `#${num} · ${pathRef.path}`,
        disambiguationPath: pathRef.path,
        pillTooltip: pathRef.path,
        tag,
        icon: isFolder ? "directory" : "file",
        tone: isFolder ? "directory" : "file",
        searchFields: [label, pathRef.path, pathRef.kind, tag, `#${num}`, String(num)],
      };
    }

    const tabRef = parsePaseoTabReferenceText(text);
    if (tabRef) {
      const kindLabel = formatPaseoTabKindLabel(tabRef.kind);
      const label = stringOrEmpty(wire.title) || `${kindLabel} · ${tabRef.id}`;
      const subtitle = formatPaseoTabSubtitle(tabRef);
      return {
        id: `paseo-tab:${tabRef.kind}:${tabRef.id}:${num}`,
        index: num,
        label,
        detail: `#${num} · ${subtitle}`,
        pillTooltip: `${kindLabel}: ${tabRef.id}${tabRef.title ? ` (${tabRef.title})` : ""}`,
        tag: kindLabel,
        icon: "plugin",
        tone: "plugin",
        searchFields: [
          label,
          tabRef.id,
          tabRef.kind,
          kindLabel,
          tabRef.title ?? "",
          tabRef.parentAgentId ?? "",
          `#${num}`,
          String(num),
        ],
      };
    }

    const wsMatch = WORKSPACE_FILE_BLOCK_RE.exec(text);
    const wsPath = wsMatch?.[1];
    const startLine = wsMatch?.[2] ? Number.parseInt(wsMatch[2], 10) : undefined;
    const endLine = wsMatch?.[3] ? Number.parseInt(wsMatch[3], 10) : undefined;
    const lineSuffix =
      startLine !== undefined && endLine !== undefined && startLine > 0 && endLine >= startLine
        ? formatLineRangeSuffix(startLine, endLine)
        : "";
    const baseTitle = stringOrEmpty(wire.title) || (wsPath ? baseNameOf(wsPath) : `Text ${num}`);
    const label =
      wsPath && lineSuffix && !baseTitle.endsWith(lineSuffix) ? `${baseTitle}${lineSuffix}` : baseTitle;
    const isFolder = Boolean(wsPath && !lineSuffix && (folderPaths.has(wsPath) || wsPath.endsWith("/")));
    return {
      id: `restored-text:${num}`,
      index: num,
      label,
      detail: `#${num} · ${wsPath ? `${wsPath}${lineSuffix}` : "Text attachment"}`,
      disambiguationPath: wsPath ? `${wsPath}${lineSuffix}` : undefined,
      tag: isFolder ? "Folder" : (extensionBadge(baseTitle) ?? "Text"),
      icon: isFolder ? "directory" : "file",
      tone: isFolder ? "directory" : "file",
      searchFields: [
        label,
        wsPath ?? "",
        startLine !== undefined ? `line ${startLine}` : "",
        startLine !== undefined && endLine !== undefined ? `${baseTitle}:${startLine}-${endLine}` : "",
        isFolder ? "folder directory" : "file",
        `#${num}`,
        String(num),
      ],
    };
  }
  if (
    wireType === "forge_issue" ||
    wireType === "github_issue" ||
    wireType === "forge_change_request" ||
    wireType === "github_pr"
  ) {
    const title = stringOrEmpty(wire.title) || `Item ${num}`;
    const number = typeof wire.number === "number" ? `#${wire.number}` : "";
    return {
      id: `wire-forge:${wireType}:${number || num}`,
      index: num,
      label: number ? `${number} ${title}` : title,
      detail: `#${num} · ${wireType.includes("issue") ? "Issue" : "PR"}`,
      tag: number || "Forge",
      icon: "file",
      tone: "file",
      searchFields: [title, number, `#${num}`, String(num)],
    };
  }
  if (wireType === "review") {
    const comments = Array.isArray(wire.comments) ? wire.comments.length : 0;
    return {
      id: `wire-review:${num}`,
      index: num,
      label: comments > 0 ? `Review (${comments})` : "Review",
      detail: `#${num} · Review comments`,
      tag: "Review",
      icon: "file",
      tone: "file",
      searchFields: ["review", `#${num}`, String(num)],
    };
  }
  const title = stringOrEmpty(wire.title) || `Attachment ${num}`;
  return {
    id: `restored:${wireType || "item"}:${num}`,
    index: num,
    label: title,
    detail: `#${num} · Attachment`,
    tag: "Attachment",
    icon: "file",
    tone: "file",
    searchFields: [title, `#${num}`, String(num)],
  };
}

function describeAttachment(
  raw: unknown,
  index: number,
  counters: { images: number; quotes: number },
  folderPaths: ReadonlySet<string>,
): RawAttachmentEntry | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const kind = stringOrEmpty(rec.kind);
  const num = index + 1;

  if (kind === "image") {
    counters.images += 1;
    const meta = asRecord(rec.metadata);
    const fileName = stringOrEmpty(meta?.fileName);
    const mime = stringOrEmpty(meta?.mimeType);
    const subtype = mime.includes("/") ? mime.split("/")[1]?.toUpperCase() : "";
    const label = fileName || `Image ${counters.images}`;
    return {
      id: `image:${stringOrEmpty(meta?.id) || num}`,
      index: num,
      label,
      detail: `#${num} · Image`,
      tag: (fileName ? extensionBadge(fileName) : undefined) || subtype || "Image",
      icon: "file",
      tone: "file",
      searchFields: [label, `image ${counters.images}`, `#${num}`, String(num), mime],
    };
  }

  if (kind === "file") {
    const att = asRecord(rec.attachment);
    const fileName = stringOrEmpty(att?.fileName) || `File ${num}`;
    const path = stringOrEmpty(att?.path);
    const mime = stringOrEmpty(att?.mimeType);
    return {
      id: `file:${stringOrEmpty(att?.id) || num}`,
      index: num,
      label: fileName,
      detail: `#${num} · Uploaded file`,
      disambiguationPath: path || undefined,
      tag: extensionBadge(fileName) ?? "File",
      icon: "file",
      tone: "file",
      searchFields: [fileName, path, mime, `#${num}`, String(num)],
    };
  }

  if (kind === "workspace_file") {
    const path = stringOrEmpty(rec.path);
    if (!path) return null;
    const sel = asRecord(rec.selection);
    const startLine =
      sel?.kind === "line_range" && typeof sel.startLine === "number" ? sel.startLine : undefined;
    const endLine =
      sel?.kind === "line_range" && typeof sel.endLine === "number" ? sel.endLine : undefined;
    const lineSuffix =
      startLine !== undefined && endLine !== undefined && startLine > 0 && endLine >= startLine
        ? formatLineRangeSuffix(startLine, endLine)
        : "";
    const isFolder = !lineSuffix && (folderPaths.has(path) || path.endsWith("/"));
    const baseName = baseNameOf(path);
    const label = `${baseName}${lineSuffix}`;
    return {
      id: `workspace:${path}${lineSuffix}:${num}`,
      index: num,
      label,
      detail: `#${num} · ${path}${lineSuffix}`,
      disambiguationPath: `${path}${lineSuffix}`,
      tag: isFolder ? "Folder" : (extensionBadge(path) ?? "File"),
      icon: isFolder ? "directory" : "file",
      tone: isFolder ? "directory" : "file",
      searchFields: [
        label,
        path,
        startLine !== undefined ? `line ${startLine}` : "",
        startLine !== undefined && endLine !== undefined ? `${baseName}:${startLine}-${endLine}` : "",
        isFolder ? "folder directory" : "file",
        `#${num}`,
        String(num),
      ],
    };
  }

  if (kind === "plugin_resource") {
    const item = asRecord(rec.item);
    const itemText = stringOrEmpty(item?.text);
    const quote = itemText ? parseMessageQuoteText(itemText) : null;
    if (quote) {
      counters.quotes += 1;
      const quoteRef = quote.quoteRef ?? `quote-${counters.quotes}`;
      const numMatch = /^quote-(\d+)$/.exec(quoteRef);
      const quoteNum = numMatch ? numMatch[1]! : String(counters.quotes);
      const preview = buildMessageQuoteTitle(quote.body);
      const label = `Quote #${quoteNum} · ${preview}`;
      const subtitle = formatQuoteSubtitle(quote.source);
      const tooltipPreview = quote.body.replace(/\s+/g, " ").trim().slice(0, 180);
      return {
        id: `quote:${quoteRef}:${num}`,
        index: num,
        label,
        detail: `#${num} · ${subtitle}`,
        fixedInsertToken: `@${quoteRef}`,
        pillTooltip: `${subtitle}: ${tooltipPreview}`,
        tag: "Quote",
        icon: "file",
        tone: "quote",
        searchFields: [
          quoteRef,
          `quote #${quoteNum}`,
          label,
          quote.body.slice(0, 160),
          "quote",
          subtitle,
          quote.source,
          `#${num}`,
          String(num),
        ],
      };
    }
    const title = stringOrEmpty(item?.title) || stringOrEmpty(item?.identifier) || `Attachment ${num}`;
    const identifier = stringOrEmpty(item?.identifier);
    const subtitle = stringOrEmpty(item?.subtitle);
    const sourceTitle = stringOrEmpty(rec.sourceTitle) || "Plugin";
    return {
      id: `plugin:${stringOrEmpty(rec.pluginId)}:${stringOrEmpty(rec.sourceId)}:${stringOrEmpty(item?.id) || num}`,
      index: num,
      label: title,
      detail: `#${num} · ${subtitle || identifier || sourceTitle}`,
      tag: sourceTitle,
      icon: "plugin",
      tone: "plugin",
      searchFields: [title, identifier, subtitle, sourceTitle, `#${num}`, String(num)],
    };
  }

  if (kind === "agent_attachment") {
    const wire = asRecord(rec.attachment);
    if (!wire) return null;
    return describeWireAgentAttachment(wire, num, counters, folderPaths);
  }

  if (
    kind === "forge_issue" ||
    kind === "github_issue" ||
    kind === "forge_change_request" ||
    kind === "github_pr"
  ) {
    const item = asRecord(rec.item);
    const title = stringOrEmpty(item?.title) || `Item ${num}`;
    const number = typeof item?.number === "number" ? `#${item.number}` : "";
    return {
      id: `forge:${kind}:${number || num}`,
      index: num,
      label: number ? `${number} ${title}` : title,
      detail: `#${num} · ${kind.includes("issue") ? "Issue" : "PR"}`,
      tag: number || "Forge",
      icon: "file",
      tone: "file",
      searchFields: [title, number, `#${num}`, String(num)],
    };
  }

  if (kind === "browser_element") {
    const att = asRecord(rec.attachment);
    const tagName = stringOrEmpty(att?.tag) || "element";
    const selector = stringOrEmpty(att?.selector);
    return {
      id: `browser:${num}`,
      index: num,
      label: `<${tagName}>`,
      detail: `#${num} · ${selector || "Browser element"}`,
      tag: "Element",
      icon: "file",
      tone: "file",
      searchFields: [tagName, selector, `#${num}`, String(num)],
    };
  }

  if (kind === "review") {
    const count = typeof rec.commentCount === "number" ? rec.commentCount : 0;
    return {
      id: `review:${num}`,
      index: num,
      label: count > 0 ? `Review (${count})` : "Review",
      detail: `#${num} · Review comments`,
      tag: "Review",
      icon: "file",
      tone: "file",
      searchFields: ["review", `#${num}`, String(num)],
    };
  }

  if (kind === "chat_history") {
    const att = asRecord(rec.attachment);
    const title = stringOrEmpty(att?.title) || "Previous conversation";
    return {
      id: `chat-history:${stringOrEmpty(rec.id) || num}`,
      index: num,
      label: title,
      detail: `#${num} · Chat history`,
      tag: "Chat",
      icon: "file",
      tone: "file",
      searchFields: [title, "chat history", `#${num}`, String(num)],
    };
  }

  return null;
}

function finalizeMentionItems(rawItems: readonly RawAttachmentEntry[]): AttachmentMentionItem[] {
  const labelCounts = new Map<string, number>();
  for (const item of rawItems) {
    if (item.fixedInsertToken) continue;
    const key = item.label.toLowerCase();
    labelCounts.set(key, (labelCounts.get(key) ?? 0) + 1);
  }

  // Disambiguate colliding labels using distinct paths first, then 1-based attachment numbers.
  const pathCounts = new Map<string, number>();
  for (const item of rawItems) {
    if (item.disambiguationPath) {
      const key = item.disambiguationPath.toLowerCase();
      pathCounts.set(key, (pathCounts.get(key) ?? 0) + 1);
    }
  }

  const fixedTokenCounts = new Map<string, number>();
  for (const item of rawItems) {
    if (item.fixedInsertToken) {
      const key = item.fixedInsertToken.toLowerCase();
      fixedTokenCounts.set(key, (fixedTokenCounts.get(key) ?? 0) + 1);
    }
  }

  return rawItems.map((item) => {
    let insertToken: string;
    if (item.fixedInsertToken) {
      const collides = (fixedTokenCounts.get(item.fixedInsertToken.toLowerCase()) ?? 0) > 1;
      insertToken = collides
        ? formatAtTag(`${item.fixedInsertToken.replace(/^@/, "")} (#${item.index})`)
        : item.fixedInsertToken;
    } else {
      const hasLabelCollision = (labelCounts.get(item.label.toLowerCase()) ?? 0) > 1;
      let tokenBase = item.label;
      if (hasLabelCollision) {
        const distinctPath =
          item.disambiguationPath &&
          (pathCounts.get(item.disambiguationPath.toLowerCase()) ?? 0) === 1;
        tokenBase = distinctPath ? item.disambiguationPath! : `${item.label} (#${item.index})`;
      }
      insertToken = formatAtTag(tokenBase);
    }
    return {
      id: item.id,
      index: item.index,
      label: item.label,
      detail: item.detail,
      tag: item.tag,
      icon: item.icon,
      tone: item.tone,
      insertToken,
      ...(item.pillTooltip ? { pillTooltip: item.pillTooltip } : {}),
      searchFields: item.searchFields.filter(Boolean),
    };
  });
}

export function buildAttachmentMentionItems(
  attachments: readonly unknown[],
  folderPaths: ReadonlySet<string>,
): AttachmentMentionItem[] {
  const counters = { images: 0, quotes: 0 };
  const rawItems: RawAttachmentEntry[] = [];
  for (let i = 0; i < attachments.length; i += 1) {
    const described = describeAttachment(attachments[i], i, counters, folderPaths);
    if (described) rawItems.push(described);
  }
  return finalizeMentionItems(rawItems);
}

/** Builds pill lookup for Composer mentions from active attachment items. */
export function buildComposerPillLookup(
  items: readonly AttachmentMentionItem[],
): Map<string, PillDescriptor> {
  const map = new Map<string, PillDescriptor>();
  for (const item of items) {
    const rawToken = item.insertToken;
    if (!rawToken) continue;
    const displayLabel = stripQuotesFromAtToken(rawToken);
    if (!map.has(rawToken)) {
      map.set(rawToken, {
        rawToken,
        displayLabel,
        tone: item.tone,
        ...(item.pillTooltip ? { tooltip: item.pillTooltip } : {}),
      });
    }
    // Also recognize the quote-free form so mobile native composers (which omit quotes) and
    // cross-device synced drafts pillify identically on Mac, web, iOS, and Android.
    if (displayLabel !== rawToken && !map.has(displayLabel)) {
      map.set(displayLabel, {
        rawToken: displayLabel,
        displayLabel,
        tone: item.tone,
        ...(item.pillTooltip ? { tooltip: item.pillTooltip } : {}),
      });
    }
  }
  return map;
}

/** Builds pill lookup for sent UserMessage bubbles from wire images + attachments. */
export function buildSentMessagePillLookup(
  images: readonly unknown[],
  attachments: readonly unknown[],
  folderPaths: ReadonlySet<string>,
): Map<string, PillDescriptor> {
  const counters = { images: 0, quotes: 0 };
  const rawItems: RawAttachmentEntry[] = [];
  let idx = 0;

  for (const img of images) {
    idx += 1;
    counters.images += 1;
    const rec = asRecord(img);
    const fileName = stringOrEmpty(rec?.fileName);
    const label = fileName || `Image ${counters.images}`;
    rawItems.push({
      id: `sent-img:${stringOrEmpty(rec?.id) || idx}`,
      index: idx,
      label,
      detail: "",
      icon: "file",
      tone: "file",
      searchFields: [label],
    });
  }

  for (const att of attachments) {
    idx += 1;
    const rec = asRecord(att);
    if (!rec) continue;
    rawItems.push(describeWireAgentAttachment(rec, idx, counters, folderPaths));
  }

  const finalized = finalizeMentionItems(rawItems);
  const map = buildComposerPillLookup(finalized);

  // Also register bare labels (without (#N) disambiguation, legacy `:N-N` single-line tokens,
  // unquoted forms, and legacy quote title tokens) in case attachments reordered on wire or came from older messages.
  for (const item of finalized) {
    const plainToken = formatAtTag(item.label);
    const plainDisplay = stripQuotesFromAtToken(plainToken);
    if (!map.has(plainToken)) {
      map.set(plainToken, {
        rawToken: plainToken,
        displayLabel: plainDisplay,
        tone: item.tone,
        ...(item.pillTooltip ? { tooltip: item.pillTooltip } : {}),
      });
    }
    if (plainDisplay !== plainToken && !map.has(plainDisplay)) {
      map.set(plainDisplay, {
        rawToken: plainDisplay,
        displayLabel: plainDisplay,
        tone: item.tone,
        ...(item.pillTooltip ? { tooltip: item.pillTooltip } : {}),
      });
    }
    const singleLineMatch = /^(.+):(\d+)$/.exec(item.label);
    if (singleLineMatch) {
      const legacyRangeToken = formatAtTag(`${singleLineMatch[1]}:${singleLineMatch[2]}-${singleLineMatch[2]}`);
      const legacyDisplay = stripQuotesFromAtToken(legacyRangeToken);
      if (!map.has(legacyRangeToken)) {
        map.set(legacyRangeToken, {
          rawToken: legacyRangeToken,
          displayLabel: legacyDisplay,
          tone: item.tone,
          ...(item.pillTooltip ? { tooltip: item.pillTooltip } : {}),
        });
      }
      if (legacyDisplay !== legacyRangeToken && !map.has(legacyDisplay)) {
        map.set(legacyDisplay, {
          rawToken: legacyDisplay,
          displayLabel: legacyDisplay,
          tone: item.tone,
          ...(item.pillTooltip ? { tooltip: item.pillTooltip } : {}),
        });
      }
    }
  }
  return map;
}

function isValidBoundaryAfterToken(text: string, endIndex: number, rawToken: string): boolean {
  if (rawToken.endsWith('"')) return true;
  if (endIndex >= text.length) return true;
  const next = text[endIndex] ?? "";
  if (/\s/.test(next)) return true;
  if (/[,;:!?)\]}>&]/.test(next)) return true;
  // Allow sentence-ending period (e.g. `@report.pdf.`) without matching prefix of `@app.tsx`.
  if (next === ".") {
    const afterDot = text[endIndex + 1];
    return afterDot === undefined || /\s/.test(afterDot);
  }
  return false;
}

function rangesOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  // Half-open [start, end) overlap so typing `@` immediately before an existing pill keeps it intact.
  return aStart < bEnd && bStart < aEnd;
}

function matchQuotedAtToken(text: string, start: number): string | null {
  if (!text.startsWith('@"', start)) return null;
  let i = start + 2;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "\n" || ch === "\r") return null;
    if (ch === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === '"') {
      if (i === start + 2) return null;
      return text.slice(start, i + 1);
    }
    i += 1;
  }
  return null;
}

export function findPillRanges(
  text: string,
  lookup: ReadonlyMap<string, PillDescriptor>,
  options?: {
    activeMention?: MentionRange | null;
    fallbackQuotedMentions?: boolean;
  },
): PillRange[] {
  if (!text || (lookup.size === 0 && !options?.fallbackQuotedMentions)) {
    return [];
  }

  const sortedEntries = Array.from(lookup.values()).sort(
    (a, b) => b.rawToken.length - a.rawToken.length,
  );
  const active = options?.activeMention ?? null;
  const fallbackQuoted = options?.fallbackQuotedMentions === true;
  const ranges: PillRange[] = [];

  let i = 0;
  while (i < text.length) {
    const atIndex = text.indexOf("@", i);
    if (atIndex < 0) break;

    // Deliberately allow non-whitespace immediately before `@` for already-known attached-item
    // tokens so typing right before a pill keeps the pill intact instead of collapsing to raw text.
    let matched: PillRange | null = null;
    for (const descriptor of sortedEntries) {
      const token = descriptor.rawToken;
      if (!text.startsWith(token, atIndex)) continue;
      const end = atIndex + token.length;
      if (!isValidBoundaryAfterToken(text, end, token)) continue;
      if (active && rangesOverlap(atIndex, end, active.start, active.end)) continue;
      matched = {
        start: atIndex,
        end,
        rawToken: token,
        displayLabel: descriptor.displayLabel,
        tone: descriptor.tone,
        ...(descriptor.tooltip ? { tooltip: descriptor.tooltip } : {}),
      };
      break;
    }

    if (!matched && fallbackQuoted) {
      const quoted = matchQuotedAtToken(text, atIndex);
      if (quoted) {
        const end = atIndex + quoted.length;
        if (!active || !rangesOverlap(atIndex, end, active.start, active.end)) {
          matched = {
            start: atIndex,
            end,
            rawToken: quoted,
            displayLabel: stripQuotesFromAtToken(quoted),
            tone: "file",
          };
        }
      }
    }

    if (matched) {
      ranges.push(matched);
      i = matched.end;
    } else {
      i = atIndex + 1;
    }
  }

  return ranges;
}

export function segmentTextWithPills(
  text: string,
  lookup: ReadonlyMap<string, PillDescriptor>,
  options?: {
    activeMention?: MentionRange | null;
    fallbackQuotedMentions?: boolean;
  },
): TextSegment[] {
  const ranges = findPillRanges(text, lookup, options);
  if (ranges.length === 0) {
    return text.length > 0 ? [{ kind: "text", text, start: 0, end: text.length }] : [];
  }
  const segments: TextSegment[] = [];
  let cursor = 0;
  for (const range of ranges) {
    if (range.start > cursor) {
      segments.push({
        kind: "text",
        text: text.slice(cursor, range.start),
        start: cursor,
        end: range.start,
      });
    }
    segments.push({
      kind: "pill",
      start: range.start,
      end: range.end,
      rawToken: range.rawToken,
      displayLabel: range.displayLabel,
      tone: range.tone,
      ...(range.tooltip ? { tooltip: range.tooltip } : {}),
    });
    cursor = range.end;
  }
  if (cursor < text.length) {
    segments.push({
      kind: "text",
      text: text.slice(cursor),
      start: cursor,
      end: text.length,
    });
  }
  return segments;
}

/**
 * Deletes an entire mention pill when backspacing immediately after (or inside) it,
 * or immediately after the single trailing space following the pill.
 */
export function computePillBackspaceDeletion(input: {
  text: string;
  cursor: number;
  pills: readonly PillRange[];
  justInsertedEnd?: number | null;
}): { text: string; cursor: number } | null {
  const { text, cursor, pills } = input;
  if (cursor <= 0 || pills.length === 0) return null;

  for (const pill of pills) {
    if (cursor === pill.end || (cursor > pill.start && cursor < pill.end)) {
      return {
        text: text.slice(0, pill.start) + text.slice(pill.end),
        cursor: pill.start,
      };
    }
    if (cursor === pill.end + 1 && text[pill.end] === " ") {
      return {
        text: text.slice(0, pill.start) + text.slice(cursor),
        cursor: pill.start,
      };
    }
  }
  return null;
}

export function computePillForwardDelete(input: {
  text: string;
  cursor: number;
  pills: readonly PillRange[];
}): { text: string; cursor: number } | null {
  const { text, cursor, pills } = input;
  for (const pill of pills) {
    if (cursor === pill.start || (cursor > pill.start && cursor < pill.end)) {
      return {
        text: text.slice(0, pill.start) + text.slice(pill.end),
        cursor: pill.start,
      };
    }
  }
  return null;
}

/**
 * Detects a single-character backspace into a pill (or the single trailing space right after it)
 * purely from `(prevText, nextText)` so mobile soft keyboards (Gboard/iOS) delete pills atomically.
 */
export function computeNativePillBackspaceEdit(input: {
  prevText: string;
  nextText: string;
  prevPills: readonly PillRange[];
  justInsertedEnd?: number | null;
}): { text: string; cursor: number } | null {
  const { prevText, nextText, prevPills } = input;
  if (prevPills.length === 0 || nextText.length !== prevText.length - 1) {
    return null;
  }

  let prefix = 0;
  const maxPrefix = nextText.length;
  while (prefix < maxPrefix && prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix += 1;
  }

  // Require a strict single-character deletion at `prefix` (never intercept replacements/IME commits).
  if (prevText.slice(prefix + 1) !== nextText.slice(prefix)) {
    return null;
  }

  const delIdx = prefix;
  for (const pill of prevPills) {
    if (delIdx >= pill.start && delIdx < pill.end) {
      return {
        text: prevText.slice(0, pill.start) + prevText.slice(pill.end),
        cursor: pill.start,
      };
    }
    if (delIdx === pill.end && prevText[pill.end] === " ") {
      return {
        text: prevText.slice(0, pill.start) + prevText.slice(pill.end + 1),
        cursor: pill.start,
      };
    }
  }
  return null;
}

export function parseColorRgb(color: string): [number, number, number] | null {
  const trimmed = color.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed === "white") return [255, 255, 255];
  if (trimmed === "black") return [0, 0, 0];

  const rgbMatch = /^rgba?\(\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)\s*[,\s]\s*(\d+(?:\.\d+)?)/.exec(
    trimmed,
  );
  if (rgbMatch) {
    return [
      Math.round(Number(rgbMatch[1])),
      Math.round(Number(rgbMatch[2])),
      Math.round(Number(rgbMatch[3])),
    ];
  }

  const hex = trimmed.startsWith("#") ? trimmed.slice(1) : "";
  if (hex.length === 3 || hex.length === 4) {
    const r = Number.parseInt(hex[0]! + hex[0]!, 16);
    const g = Number.parseInt(hex[1]! + hex[1]!, 16);
    const b = Number.parseInt(hex[2]! + hex[2]!, 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  } else if (hex.length === 6 || hex.length === 8) {
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return [r, g, b];
    }
  }
  return null;
}

/** Infers Paseo's live dark/light theme from a resolved text foreground color. */
export function detectThemeModeFromForeground(color: unknown): "dark" | "light" | null {
  if (typeof color !== "string") return null;
  const rgb = parseColorRgb(color);
  if (!rgb) return null;
  const luminance = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  return luminance >= 128 ? "dark" : "light";
}

export interface MeasuredTextLine {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  ascender?: number;
  descender?: number;
  capHeight?: number;
}

export interface LinePillSegment {
  kind: "text" | "pill";
  text: string;
  key: string;
}

export interface LinePillRow {
  lineIndex: number;
  lineX: number;
  lineY: number;
  lineWidth: number;
  lineHeight: number;
  ascender?: number;
  descender?: number;
  capHeight?: number;
  lineText: string;
  segments: LinePillSegment[];
}

export interface PillBoxFrame {
  key: string;
  left: number;
  width: number;
}

export interface ComposerDisplayPill {
  start: number;
  end: number;
  canonicalStart: number;
  canonicalEnd: number;
  blockStart: number;
  blockEnd: number;
  hasLeftPad: boolean;
  hasRightPad: boolean;
  rawToken: string;
  displayLabel: string;
}

export interface ComposerPillDisplay {
  displayText: string;
  pills: readonly ComposerDisplayPill[];
  padPositions: readonly number[];
}

/**
 * Formats canonical composer text for native mobile EditText by inserting a pure-ASCII pad space
 * (`0x20`) on each pill side that already borders an ASCII space. Using pure ASCII avoids Android
 * fallback-font line-height inflation while giving Mac-like outer breathing room around pills.
 */
export function formatComposerPillDisplay(
  canonicalText: string,
  pills: readonly Pick<PillRange, "start" | "end" | "rawToken" | "displayLabel">[],
): ComposerPillDisplay {
  const canonical = stripNativePillSpaces(canonicalText);
  if (!canonical || pills.length === 0) {
    return { displayText: canonical, pills: [], padPositions: [] };
  }

  let out = "";
  let cursor = 0;
  const padPositions: number[] = [];
  const displayPills: ComposerDisplayPill[] = [];

  for (const pill of pills) {
    if (pill.start < cursor || pill.end > canonical.length) continue;
    if (pill.start > cursor) {
      out += canonical.slice(cursor, pill.start);
    }
    const hasLeftPad = pill.start > 0 && canonical[pill.start - 1] === " ";
    if (hasLeftPad) {
      padPositions.push(out.length);
      out += " ";
    }
    const displayStart = out.length;
    out += canonical.slice(pill.start, pill.end);
    const displayEnd = out.length;
    const hasRightPad = pill.end < canonical.length && canonical[pill.end] === " ";
    if (hasRightPad) {
      padPositions.push(out.length);
      out += " ";
    }
    displayPills.push({
      start: displayStart,
      end: displayEnd,
      canonicalStart: pill.start,
      canonicalEnd: pill.end,
      blockStart: hasLeftPad ? displayStart - 1 : displayStart,
      blockEnd: hasRightPad ? displayEnd + 1 : displayEnd,
      hasLeftPad,
      hasRightPad,
      rawToken: pill.rawToken,
      displayLabel: pill.displayLabel,
    });
    cursor = pill.end;
  }

  if (cursor < canonical.length) {
    out += canonical.slice(cursor);
  }
  return { displayText: out, pills: displayPills, padPositions };
}

/** Maps a canonical string offset onto the corresponding offset in `displayText`. */
export function mapCanonicalOffsetToDisplay(
  canonicalOffset: number,
  display: Pick<ComposerPillDisplay, "displayText" | "pills" | "padPositions">,
): number {
  const offset = Math.max(0, canonicalOffset);
  for (const pill of display.pills) {
    if (offset < pill.canonicalStart) break;
    if (offset === pill.canonicalStart) {
      return pill.blockStart;
    }
    if (offset < pill.canonicalEnd) {
      return pill.start + (offset - pill.canonicalStart);
    }
    if (offset === pill.canonicalEnd) {
      return pill.blockEnd;
    }
  }
  // Offset is strictly outside every pill: add every pad space whose canonical position is <= offset.
  let shift = 0;
  for (let i = 0; i < display.padPositions.length; i += 1) {
    const canonicalInsertPos = display.padPositions[i]! - i;
    if (canonicalInsertPos <= offset) {
      shift += 1;
    } else {
      break;
    }
  }
  return Math.max(0, Math.min(display.displayText.length, offset + shift));
}

function countLessThan(sorted: readonly number[], target: number): number {
  let count = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    if (sorted[i]! < target) count += 1;
    else break;
  }
  return count;
}

/** Maps a `displayText` offset back onto canonical coordinates. */
export function mapDisplayOffsetToCanonical(
  displayOffset: number,
  padPositions: readonly number[],
): number {
  const clamped = Math.max(0, displayOffset);
  return Math.max(0, clamped - countLessThan(padPositions, clamped));
}

/**
 * Returns the sorted display indices of extra ASCII pad spaces currently present next to pills.
 */
export function collectComposerPadPositions(
  displayText: string,
  pills: readonly Pick<PillRange, "start" | "end">[],
): number[] {
  const normalized = stripNativePillSpaces(displayText);
  if (!normalized || pills.length === 0) return [];

  const removeIndices = new Set<number>();
  for (const pill of pills) {
    if (
      pill.start >= 2 &&
      normalized[pill.start - 1] === " " &&
      normalized[pill.start - 2] === " " &&
      !removeIndices.has(pill.start - 2)
    ) {
      removeIndices.add(pill.start - 1);
    }
    if (
      pill.end + 1 < normalized.length &&
      normalized[pill.end] === " " &&
      normalized[pill.end + 1] === " " &&
      !removeIndices.has(pill.end + 1)
    ) {
      removeIndices.add(pill.end);
    }
  }
  return Array.from(removeIndices).sort((a, b) => a - b);
}

/**
 * Collapses the extra ASCII pad spaces immediately bordering known pills in a native composer
 * display string back into canonical single ASCII spaces.
 */
export function stripComposerPillPadSpaces(
  displayText: string,
  pills: readonly Pick<PillRange, "start" | "end">[],
): string {
  const normalized = stripNativePillSpaces(displayText);
  if (!normalized || pills.length === 0) return normalized;

  const padPositions = collectComposerPadPositions(normalized, pills);
  if (padPositions.length === 0) return normalized;
  const removeIndices = new Set(padPositions);

  let out = "";
  for (let i = 0; i < normalized.length; i += 1) {
    if (!removeIndices.has(i)) out += normalized[i]!;
  }
  return out;
}

/** Infers the post-edit caret offset in `nextText` from a single text change diff. */
export function inferPostEditCursor(
  prevText: string,
  nextText: string,
  fallbackCursor: number,
): number {
  if (prevText === nextText) {
    return Math.max(0, Math.min(fallbackCursor, nextText.length));
  }
  let prefix = 0;
  const minLen = Math.min(prevText.length, nextText.length);
  while (prefix < minLen && prevText.charCodeAt(prefix) === nextText.charCodeAt(prefix)) {
    prefix += 1;
  }
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    prevText.charCodeAt(prevText.length - 1 - suffix) ===
      nextText.charCodeAt(nextText.length - 1 - suffix)
  ) {
    suffix += 1;
  }
  return nextText.length - suffix;
}

/**
 * Enforces solid-block atomic pill selection on native mobile: the caret can never land inside a
 * pill (or its inner pad spaces), jumping across the pill on directional movement and snapping to
 * the nearer outer edge on direct taps, while range selections expand to cover whole pills.
 */
export function snapNativeComposerSelection(input: {
  selection: { start: number; end: number };
  prevSelection?: { start: number; end: number } | null;
  pills: readonly Pick<ComposerDisplayPill, "blockStart" | "blockEnd">[];
}): { start: number; end: number; snapped: boolean } {
  const { selection, prevSelection, pills } = input;
  if (pills.length === 0) {
    return { start: selection.start, end: selection.end, snapped: false };
  }

  if (selection.start === selection.end) {
    const pos = selection.start;
    for (const pill of pills) {
      if (pill.blockStart < pos && pos < pill.blockEnd) {
        let target: number;
        const prevPos =
          prevSelection && prevSelection.start === prevSelection.end ? prevSelection.start : null;
        // Directional scrub / arrow stepping enters from the immediate opposite edge (within 2 chars);
        // direct finger taps from elsewhere snap to whichever outer edge is closer to the tap.
        const steppedLeftFromRightEdge =
          prevPos !== null && prevPos >= pill.blockEnd && prevPos - pos <= 2;
        const steppedRightFromLeftEdge =
          prevPos !== null && prevPos <= pill.blockStart && pos - prevPos <= 2;
        if (steppedLeftFromRightEdge) {
          target = pill.blockStart;
        } else if (steppedRightFromLeftEdge) {
          target = pill.blockEnd;
        } else {
          target = pos - pill.blockStart < pill.blockEnd - pos ? pill.blockStart : pill.blockEnd;
        }
        return { start: target, end: target, snapped: target !== pos };
      }
    }
    return { start: pos, end: pos, snapped: false };
  }

  let nextStart = Math.min(selection.start, selection.end);
  let nextEnd = Math.max(selection.start, selection.end);
  for (const pill of pills) {
    if (pill.blockStart < nextStart && nextStart < pill.blockEnd) {
      nextStart = pill.blockStart;
    }
    if (pill.blockStart < nextEnd && nextEnd < pill.blockEnd) {
      nextEnd = pill.blockEnd;
    }
  }
  const snapped = nextStart !== selection.start || nextEnd !== selection.end;
  return { start: nextStart, end: nextEnd, snapped };
}

/**
 * Handles single-character Backspace diffs directly on formatted native composer display text so
 * deleting from a pill's right edge or trailing space removes the whole pill atomically, and
 * backspacing the space right before a pill removes the outer + pad space cleanly together.
 */
export function computeNativeComposerDisplayBackspace(input: {
  prevDisplay: string;
  nextDisplay: string;
  prevPills: readonly ComposerDisplayPill[];
  prevCursor?: number | null;
}): { displayText: string; cursor: number } | null {
  const { prevDisplay, nextDisplay, prevPills, prevCursor } = input;
  if (prevPills.length === 0 || nextDisplay.length !== prevDisplay.length - 1) {
    return null;
  }

  let delIdx: number;
  if (
    typeof prevCursor === "number" &&
    prevCursor >= 1 &&
    prevCursor <= prevDisplay.length &&
    prevDisplay.slice(0, prevCursor - 1) + prevDisplay.slice(prevCursor) === nextDisplay
  ) {
    delIdx = prevCursor - 1;
  } else {
    delIdx = 0;
    while (delIdx < nextDisplay.length && prevDisplay[delIdx] === nextDisplay[delIdx]) {
      delIdx += 1;
    }
    if (prevDisplay.slice(delIdx + 1) !== nextDisplay.slice(delIdx)) {
      return null;
    }
  }

  for (const pill of prevPills) {
    // 1. Deleted a char inside the pill, its right pad space, or the outer trailing space after it.
    const deletedTrailingOuterSpace =
      pill.hasRightPad && delIdx === pill.blockEnd && prevDisplay[delIdx] === " ";
    const deletedRightPadOrInterior = delIdx >= pill.start && delIdx < pill.blockEnd;
    const deletedUnpaddedTrailingSpace =
      !pill.hasRightPad && delIdx === pill.end && prevDisplay[delIdx] === " ";

    if (deletedRightPadOrInterior || deletedTrailingOuterSpace || deletedUnpaddedTrailingSpace) {
      const removeStart = pill.blockStart;
      let removeEnd = pill.blockEnd;
      if (deletedTrailingOuterSpace || deletedUnpaddedTrailingSpace) {
        removeEnd = delIdx + 1;
      } else if (pill.hasRightPad && prevDisplay[pill.blockEnd] === " ") {
        // Also collapse the outer trailing space when pressing Backspace flush at blockEnd
        // so deleting a pill between two words leaves one clean space instead of two.
        removeEnd = pill.blockEnd + 1;
      }
      const next = prevDisplay.slice(0, removeStart) + prevDisplay.slice(removeEnd);
      return { displayText: next, cursor: removeStart };
    }

    // 2. Cursor was at blockStart (`here | [@pill]`) and deleted the canonical space before the pill
    //    (common-prefix diff of deleting either of two adjacent spaces lands on `pill.blockStart`).
    if (
      pill.hasLeftPad &&
      (delIdx === pill.blockStart || delIdx === pill.blockStart - 1) &&
      prevDisplay[delIdx] === " "
    ) {
      const cutStart = pill.blockStart - 1;
      const next = prevDisplay.slice(0, cutStart) + prevDisplay.slice(pill.start);
      return { displayText: next, cursor: cutStart };
    }
  }

  return null;
}

/**
 * Maps measured segment widths onto symmetric pill box `{ left, width }` frames with adaptive
 * horizontal overhang (`overhangX` when bordered by whitespace/line edges, `compactOverhangX`
 * when glued directly to punctuation or adjacent characters).
 */
export function computeNativePillBoxFrames(input: {
  segments: readonly LinePillSegment[];
  segmentWidths: readonly (number | undefined)[];
  overhangX: number;
  compactOverhangX?: number;
  lineText?: string;
  minLeft?: number;
  maxRight?: number;
}): PillBoxFrame[] {
  const { segments, segmentWidths, overhangX, compactOverhangX, lineText, minLeft, maxRight } = input;
  const tightOverhang =
    typeof compactOverhangX === "number" && Number.isFinite(compactOverhangX)
      ? compactOverhangX
      : overhangX;
  const hasMinLeft = typeof minLeft === "number" && Number.isFinite(minLeft);
  const hasMaxRight = typeof maxRight === "number" && Number.isFinite(maxRight);
  const frames: PillBoxFrame[] = [];
  let cursorX = 0;
  let charOffset = 0;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]!;
    const w = segmentWidths[i];
    if (typeof w !== "number" || !Number.isFinite(w) || w < 0) {
      return [];
    }
    if (seg.kind === "pill" && w > 0) {
      const charBefore = charOffset > 0 && lineText ? lineText[charOffset - 1] : "";
      const charAfter =
        lineText && charOffset + seg.text.length < lineText.length
          ? lineText[charOffset + seg.text.length]
          : "";
      const leftPad = !charBefore || /\s/.test(charBefore) ? overhangX : tightOverhang;
      const rightPad = !charAfter || /\s/.test(charAfter) ? overhangX : tightOverhang;
      const rawLeft = cursorX - leftPad;
      const rawRight = cursorX + w + rightPad;
      const left = hasMinLeft ? Math.max(minLeft, rawLeft) : rawLeft;
      const right = hasMaxRight ? Math.min(maxRight, rawRight) : rawRight;
      frames.push({
        key: seg.key,
        left,
        width: Math.max(4, right - left),
      });
    }
    cursorX += w;
    charOffset += seg.text.length;
  }
  return frames;
}

export interface AndroidFontScaleCalibrationState {
  scale: number;
  lo: number;
  hi: number;
  attempts: number;
  converged: boolean;
  bestScale: number;
  bestRelErr: number;
}

const ANDROID_DEFAULT_EDITTEXT_FONT_SIZE = 14;

export function createInitialAndroidFontScaleCalibration(
  initialScale = 1,
): AndroidFontScaleCalibrationState {
  const clamped =
    Number.isFinite(initialScale) && initialScale >= 0.78 && initialScale <= 1.15
      ? initialScale
      : 1;
  return {
    scale: clamped,
    lo: 0.78,
    hi: 1.15,
    attempts: 0,
    converged: false,
    bestScale: clamped,
    bestRelErr: Number.POSITIVE_INFINITY,
  };
}

/**
 * Self-calibrates Android `<Text>` `fontSize` against `PasteInputEditText`'s true `DynamicLayout`
 * height (`onContentSizeChange`) so wrapped line breaks, horizontal widths, and vertical pitches
 * match 1:1 even when Fabric `PasteInputEditText` defaults to 14sp or OEM font scaling differs.
 */
export function stepAndroidFontScaleCalibration(input: {
  state: AndroidFontScaleCalibrationState;
  editLayoutHeight: number;
  measuredContentHeight: number;
  measuredLineCount: number;
  baseFontSize?: number;
}): AndroidFontScaleCalibrationState {
  const { state, editLayoutHeight, measuredContentHeight, measuredLineCount, baseFontSize } = input;
  if (
    state.converged ||
    !Number.isFinite(editLayoutHeight) ||
    !Number.isFinite(measuredContentHeight) ||
    !Number.isFinite(measuredLineCount) ||
    editLayoutHeight <= 0 ||
    measuredContentHeight <= 0 ||
    measuredLineCount <= 0
  ) {
    return state;
  }

  const ratio = editLayoutHeight / measuredContentHeight;
  const relErr = Math.abs(ratio - 1);
  const bestScale = relErr < state.bestRelErr ? state.scale : state.bestScale;
  const bestRelErr = relErr < state.bestRelErr ? relErr : state.bestRelErr;

  if (relErr <= 0.012) {
    return {
      ...state,
      bestScale,
      bestRelErr,
      converged: true,
    };
  }

  if (state.attempts >= 6) {
    return {
      ...state,
      scale: bestScale,
      bestScale,
      bestRelErr,
      converged: true,
    };
  }

  const perLine = measuredContentHeight / measuredLineCount;
  const round4 = (v: number) => Math.round(v * 10000) / 10000;

  if (ratio < 1) {
    const nextHi = Math.min(state.hi, state.scale);
    const nextLo = state.lo;
    if (nextHi - nextLo < 0.006) {
      return {
        ...state,
        scale: bestScale,
        lo: nextLo,
        hi: nextHi,
        bestScale,
        bestRelErr,
        converged: true,
      };
    }
    let candidate = (nextLo + nextHi) / 2;
    // PasteTextInput on Android Fabric often renders at ViewDefaults.FONT_SIZE_SP (14sp) even when
    // style.fontSize is larger (e.g. 15sp): test 14/baseFontSize first for 1-step convergence.
    const defaultEditTextScale =
      state.attempts === 0 &&
      typeof baseFontSize === "number" &&
      Number.isFinite(baseFontSize) &&
      baseFontSize > ANDROID_DEFAULT_EDITTEXT_FONT_SIZE
        ? ANDROID_DEFAULT_EDITTEXT_FONT_SIZE / baseFontSize
        : null;
    if (
      defaultEditTextScale !== null &&
      defaultEditTextScale >= nextLo + 0.002 &&
      defaultEditTextScale <= nextHi - 0.002
    ) {
      candidate = defaultEditTextScale;
    } else if (ratio >= 0.86) {
      candidate = state.scale * ratio;
    } else if (measuredLineCount > 1 && perLine > 0) {
      for (let targetLines = measuredLineCount - 1; targetLines >= 1; targetLines -= 1) {
        const est = state.scale * (editLayoutHeight / (targetLines * perLine));
        if (est >= nextLo + 0.002 && est <= nextHi - 0.002) {
          candidate = est;
          break;
        }
      }
    }
    const clamped = round4(Math.max(nextLo + 0.002, Math.min(nextHi - 0.002, candidate)));
    return {
      scale: clamped,
      lo: nextLo,
      hi: nextHi,
      attempts: state.attempts + 1,
      converged: false,
      bestScale,
      bestRelErr,
    };
  }

  const nextLo = Math.max(state.lo, state.scale);
  const nextHi = state.hi;
  if (nextHi - nextLo < 0.006) {
    return {
      ...state,
      scale: bestScale,
      lo: nextLo,
      hi: nextHi,
      bestScale,
      bestRelErr,
      converged: true,
    };
  }
  let candidate = (nextLo + nextHi) / 2;
  if (ratio <= 1.15) {
    candidate = state.scale * ratio;
  } else if (perLine > 0) {
    for (
      let targetLines = measuredLineCount + 1;
      targetLines <= measuredLineCount + 6;
      targetLines += 1
    ) {
      const est = state.scale * (editLayoutHeight / (targetLines * perLine));
      if (est >= nextLo + 0.002 && est <= nextHi - 0.002) {
        candidate = est;
        break;
      }
    }
  }
  const clamped = round4(Math.max(nextLo + 0.002, Math.min(nextHi - 0.002, candidate)));
  return {
    scale: clamped,
    lo: nextLo,
    hi: nextHi,
    attempts: state.attempts + 1,
    converged: false,
    bestScale,
    bestRelErr,
  };
}

/**
 * Calibrates Android `<Text>` StaticLayout vertical coordinates against `PasteInputEditText`'s
 * actual `DynamicLayout` height from `onContentSizeChange`, ignoring transient line-count mismatches.
 */
export function computeNativeVerticalScale(input: {
  editLayoutHeight: number;
  measuredContentHeight: number;
  prevScale?: number;
}): number {
  const fallback =
    typeof input.prevScale === "number" && Number.isFinite(input.prevScale) && input.prevScale > 0
      ? input.prevScale
      : 1;
  if (
    !Number.isFinite(input.editLayoutHeight) ||
    !Number.isFinite(input.measuredContentHeight) ||
    input.editLayoutHeight <= 0 ||
    input.measuredContentHeight <= 0
  ) {
    return fallback;
  }
  const ratio = input.editLayoutHeight / input.measuredContentHeight;
  if (ratio < 0.84 || ratio > 1.18) {
    return fallback;
  }
  return ratio;
}

/**
 * Computes exact pill row top & box height for native mobile overlays. On Android, centers
 * optically around `[baseline - capHeight, baseline]` while clearing descenders (`p`/`g`) and
 * keeping a crisp inter-line gap so stacked pills never collide.
 */
export function computeNativePillRowMetrics(input: {
  lineY: number;
  lineHeight: number;
  ascender?: number;
  descender?: number;
  capHeight?: number;
  scaleY?: number;
  isAndroid: boolean;
}): { top: number; height: number; explicitBoxHeight: boolean } {
  const scaleY =
    typeof input.scaleY === "number" && Number.isFinite(input.scaleY) && input.scaleY > 0
      ? input.scaleY
      : 1;
  const scaledY = input.lineY * scaleY;
  const scaledHeight = Math.max(1, input.lineHeight * scaleY);

  if (!input.isAndroid) {
    return { top: scaledY, height: scaledHeight, explicitBoxHeight: false };
  }

  const ascender =
    typeof input.ascender === "number" && Number.isFinite(input.ascender) && input.ascender > 0
      ? input.ascender
      : 0;
  const capHeight =
    typeof input.capHeight === "number" && Number.isFinite(input.capHeight) && input.capHeight > 0
      ? input.capHeight
      : 0;
  const descender =
    typeof input.descender === "number" && Number.isFinite(input.descender) && input.descender > 0
      ? input.descender
      : 0;

  if (ascender > 0 && capHeight > 0) {
    const baselineInLine = Math.min(scaledHeight, ascender * scaleY);
    const scaledCap = capHeight * scaleY;
    const capTopInLine = baselineInLine - scaledCap;
    const descNeed =
      descender > 0 ? Math.min(descender * scaleY, scaledCap * 0.28) : scaledCap * 0.26;
    const maxBoxHeight = Math.max(scaledCap + descNeed + 2, scaledHeight - 1.1);
    const desiredBottomPad = descNeed + 1.1;
    const desiredTopPad = Math.max(2.0, desiredBottomPad - 0.8);
    const unclampedHeight = scaledCap + desiredTopPad + desiredBottomPad;
    let topPad: number;
    let bottomPad: number;
    if (unclampedHeight <= maxBoxHeight) {
      topPad = desiredTopPad;
      bottomPad = desiredBottomPad;
    } else {
      const slack = Math.max(0, maxBoxHeight - scaledCap);
      bottomPad = Math.min(desiredBottomPad, Math.max(descNeed + 0.65, slack * 0.6));
      topPad = Math.max(1.6, slack - bottomPad);
    }
    const boxHeight = scaledCap + topPad + bottomPad;
    return {
      top: scaledY + capTopInLine - topPad,
      height: boxHeight,
      explicitBoxHeight: true,
    };
  }

  const fallbackHeight = Math.max(1, scaledHeight - 2);
  return {
    top: scaledY + (scaledHeight - fallbackHeight) / 2 - 1.5,
    height: fallbackHeight,
    explicitBoxHeight: false,
  };
}

const EDITING_MENTION_TERMINATOR_RE = /[\s\n\r\t"'<>,;:!?)\]}>&]/;

/**
 * Reconciles React's last committed `activeMention` with the live ProseMirror string during a
 * synchronous edit transaction so autocomplete picks and boundary keystrokes pillify on frame 0.
 */
export function resolveEditingActiveMention(input: {
  source: string;
  activeMention: MentionRange | null;
  prevSource?: string;
  suppressedStart?: number | null;
}): MentionRange | null {
  const { source, activeMention, prevSource, suppressedStart } = input;
  if (!activeMention) return null;
  if (suppressedStart !== null && suppressedStart !== undefined && suppressedStart === activeMention.start) {
    return null;
  }
  if (activeMention.start < 0 || source[activeMention.start] !== "@") {
    return null;
  }

  const prefixMatches =
    activeMention.end <= source.length &&
    source.slice(activeMention.start + 1, activeMention.end) === activeMention.query;

  if (prefixMatches && activeMention.end < source.length) {
    const nextChar = source[activeMention.end]!;
    if (EDITING_MENTION_TERMINATOR_RE.test(nextChar)) {
      const prevNextChar = prevSource !== undefined ? prevSource[activeMention.end] : undefined;
      if (
        prevSource === undefined ||
        prevNextChar !== nextChar ||
        source.length > prevSource.length
      ) {
        return null;
      }
      return activeMention;
    }

    let expandedEnd = activeMention.end;
    while (expandedEnd < source.length && !INVALID_MENTION_QUERY_CHARS.test(source[expandedEnd]!)) {
      expandedEnd += 1;
    }
    return {
      start: activeMention.start,
      end: expandedEnd,
      query: source.slice(activeMention.start + 1, expandedEnd),
    };
  }

  return activeMention;
}

/**
 * Mirrors Paseo's patched Android `PasteInputEditText.getExtendedPaddingTop()` so underlay pill
 * rows stay vertically aligned with EditText's centered single-line and bottom-anchored bounds.
 */
export function computeAndroidExtendedPaddingTop(input: {
  inputHeight: number;
  paddingTop: number;
  paddingBottom: number;
  intrinsicMin: number;
  contentHeight: number;
  firstLineHeight: number;
  lineCount: number;
}): number {
  const {
    inputHeight,
    paddingTop,
    paddingBottom,
    intrinsicMin,
    contentHeight,
    firstLineHeight,
    lineCount,
  } = input;
  if (intrinsicMin <= 0 || inputHeight <= 0 || contentHeight <= 0 || lineCount <= 0) {
    return 0;
  }
  const viewport = Math.max(0, inputHeight - paddingTop - paddingBottom);
  const lineBox = viewport <= intrinsicMin && lineCount > 1 ? firstLineHeight : contentHeight;
  const inset = Math.max(0, Math.min(viewport, intrinsicMin) - lineBox) / 2;
  const bottomAnchor = Math.max(0, viewport - Math.max(intrinsicMin, contentHeight));
  return inset + bottomAnchor;
}

/**
 * Maps canonical pill ranges `[start, end)` in `text` onto React Native `onTextLayout` lines,
 * handling iOS trailing newlines/spaces, Android stripped wrap boundaries, and multi-line pills.
 */
export function mapPillsToMeasuredLines(
  text: string,
  pills: readonly Pick<PillRange, "start" | "end">[],
  lines: readonly MeasuredTextLine[],
): LinePillRow[] {
  if (!text || pills.length === 0 || lines.length === 0) {
    return [];
  }

  const rows: LinePillRow[] = [];
  let cursor = 0;

  for (let lineIndex = 0; lineIndex < lines.length; lineIndex += 1) {
    const line = lines[lineIndex]!;
    const rawLineText = (line.text ?? "").replace(/\u200B/g, "");
    const strippedLine = rawLineText.replace(/[\r\n]+$/, "");
    let lineStart = cursor;
    let lineEnd = cursor;

    if (rawLineText.length > 0 && text.startsWith(rawLineText, cursor)) {
      lineStart = cursor;
      lineEnd = cursor + strippedLine.length;
      cursor += rawLineText.length;
    } else if (strippedLine.length === 0) {
      // Blank line: consume one explicit newline if present.
      lineStart = cursor;
      lineEnd = cursor;
      if (text.startsWith("\r\n", cursor)) {
        cursor += 2;
      } else if (text[cursor] === "\n" || text[cursor] === "\r") {
        cursor += 1;
      }
    } else {
      // Android StaticLayout strips `\n` (and occasionally a soft-wrap space) between lines.
      // Scan forward up to 64 chars (for multi-char lines) so rapid typing or paste before the
      // next onTextLayout never drops downstream pills.
      let matchedPos = -1;
      const scanWindow = strippedLine.length >= 3 ? 64 : 3;
      const maxScan = Math.min(text.length, cursor + scanWindow);
      for (let probe = cursor; probe <= maxScan; probe += 1) {
        if (text.startsWith(strippedLine, probe)) {
          matchedPos = probe;
          break;
        }
      }
      if (matchedPos === -1) {
        // Fallback when user just typed characters after an already-measured line prefix.
        const maxPrefix = Math.min(strippedLine.length, text.length - cursor);
        let shared = 0;
        while (
          shared < maxPrefix &&
          strippedLine.charCodeAt(shared) === text.charCodeAt(cursor + shared)
        ) {
          shared += 1;
        }
        if (shared === 0) continue;
        lineStart = cursor;
        lineEnd = cursor + shared;
        cursor = lineEnd;
      } else {
        lineStart = matchedPos;
        lineEnd = matchedPos + strippedLine.length;
        cursor = lineEnd;
        if (text.startsWith("\r\n", cursor)) {
          cursor += 2;
        } else if (text[cursor] === "\n" || text[cursor] === "\r") {
          cursor += 1;
        }
      }
    }

    if (lineEnd <= lineStart) continue;

    const lineText = text.slice(lineStart, lineEnd);
    const segments: LinePillSegment[] = [];
    let localCursor = 0;
    let hasPillOnLine = false;

    for (const pill of pills) {
      if (pill.end <= lineStart || pill.start >= lineEnd) continue;
      let sliceStart = Math.max(pill.start, lineStart) - lineStart;
      let sliceEnd = Math.min(pill.end, lineEnd) - lineStart;
      if (sliceEnd <= sliceStart) continue;

      // Trim trailing wrap whitespace on a pill that continues onto the next line so the pill border
      // hugs the last visible word instead of extending over an invisible line-end space.
      if (pill.end > lineEnd) {
        while (
          sliceEnd > sliceStart &&
          (lineText[sliceEnd - 1] === " " ||
            lineText[sliceEnd - 1] === "\t" ||
            lineText[sliceEnd - 1] === "\u2002" ||
            lineText[sliceEnd - 1] === "\u2003")
        ) {
          sliceEnd -= 1;
        }
      }
      if (pill.start < lineStart) {
        while (
          sliceStart < sliceEnd &&
          (lineText[sliceStart] === " " ||
            lineText[sliceStart] === "\t" ||
            lineText[sliceStart] === "\u2002" ||
            lineText[sliceStart] === "\u2003")
        ) {
          sliceStart += 1;
        }
      }
      if (sliceEnd <= sliceStart) continue;

      if (sliceStart > localCursor) {
        segments.push({
          kind: "text",
          text: lineText.slice(localCursor, sliceStart),
          key: `l${lineIndex}-t${localCursor}`,
        });
      }
      segments.push({
        kind: "pill",
        text: lineText.slice(sliceStart, sliceEnd),
        key: `l${lineIndex}-p${sliceStart}`,
      });
      localCursor = sliceEnd;
      hasPillOnLine = true;
    }

    if (hasPillOnLine) {
      rows.push({
        lineIndex,
        lineX: Number.isFinite(line.x) ? line.x : 0,
        lineY: Number.isFinite(line.y) ? line.y : 0,
        lineWidth: Number.isFinite(line.width) && line.width > 0 ? line.width : 0,
        lineHeight: Number.isFinite(line.height) && line.height > 0 ? line.height : 20,
        ...(typeof line.ascender === "number" && Number.isFinite(line.ascender)
          ? { ascender: line.ascender }
          : {}),
        ...(typeof line.descender === "number" && Number.isFinite(line.descender)
          ? { descender: line.descender }
          : {}),
        ...(typeof line.capHeight === "number" && Number.isFinite(line.capHeight)
          ? { capHeight: line.capHeight }
          : {}),
        lineText,
        segments,
      });
    }
  }

  return rows;
}

/**
 * Computes floating "Add to chat" vertical position respecting the user's preferred placement
 * (`below` by default so mobile text-selection menus above highlighted text never overlap).
 */
export function computeQuotePopoverTop(input: {
  anchorTop: number;
  anchorBottom: number;
  buttonHeight: number;
  viewportHeight: number;
  preferred: "below" | "above";
  gap?: number;
  margin?: number;
  externalRect?: { left: number; right: number; top: number; bottom: number } | null;
  buttonLeft?: number;
  buttonWidth?: number;
}): number {
  const gap = input.gap ?? 10;
  const margin = input.margin ?? 12;
  const aboveTop = input.anchorTop - input.buttonHeight - gap;
  const rawBelowTop = input.anchorBottom + gap;
  const maxTop = Math.max(margin, input.viewportHeight - input.buttonHeight - margin);
  const clampedBelowTop = Math.min(maxTop, rawBelowTop);
  const fitsBelow = rawBelowTop + input.buttonHeight <= input.viewportHeight - margin;
  const fitsAbove = aboveTop >= margin;

  let top =
    input.preferred === "above"
      ? fitsAbove
        ? aboveTop
        : clampedBelowTop
      : fitsBelow
        ? rawBelowTop
        : fitsAbove
          ? aboveTop
          : clampedBelowTop;

  const ext = input.externalRect;
  if (ext && input.buttonLeft !== undefined && input.buttonWidth !== undefined) {
    const overlaps = (candidateTop: number) =>
      input.buttonLeft! < ext.right + 4 &&
      input.buttonLeft! + input.buttonWidth! + 4 > ext.left &&
      candidateTop < ext.bottom + 4 &&
      candidateTop + input.buttonHeight + 4 > ext.top;
    if (overlaps(top)) {
      if (input.preferred === "below") {
        const pushedBelow = ext.bottom + 6;
        if (pushedBelow + input.buttonHeight <= input.viewportHeight - margin) {
          top = pushedBelow;
        } else if (fitsAbove && !overlaps(aboveTop)) {
          top = aboveTop;
        }
      } else {
        if (fitsBelow && !overlaps(rawBelowTop)) {
          top = rawBelowTop;
        } else {
          top = Math.max(margin, ext.top - input.buttonHeight - 6);
        }
      }
    }
  }

  return Math.max(margin, Math.min(maxTop, top));
}

export function computePillArrowTarget(input: {
  cursor: number;
  direction: "left" | "right";
  pills: readonly PillRange[];
}): number | null {
  const { cursor, direction, pills } = input;
  for (const pill of pills) {
    if (direction === "left" && cursor === pill.end) {
      return pill.start;
    }
    if (direction === "right" && cursor === pill.start) {
      return pill.end;
    }
  }
  return null;
}

function mergeMatchRanges(indices: readonly number[]): MatchRange[] {
  if (indices.length === 0) return [];
  const ranges: MatchRange[] = [];
  let start = indices[0]!;
  let end = start + 1;
  for (let i = 1; i < indices.length; i += 1) {
    const next = indices[i]!;
    if (next === end) {
      end += 1;
    } else {
      ranges.push({ start, end });
      start = next;
      end = next + 1;
    }
  }
  ranges.push({ start, end });
  return ranges;
}

function scoreItem(
  item: AttachmentMentionItem,
  normalizedQuery: string,
): { rank: number; labelMatches?: MatchRange[] } | null {
  if (normalizedQuery.length === 0) {
    return { rank: 0 };
  }

  const indexMatch = /^#?(\d+)$/.exec(normalizedQuery);
  if (indexMatch && Number(indexMatch[1]) === item.index) {
    return { rank: 0 };
  }

  const lowerLabel = item.label.toLowerCase();
  const substrIdx = lowerLabel.indexOf(normalizedQuery);
  if (substrIdx >= 0) {
    return {
      rank: substrIdx === 0 ? 1 : 2,
      labelMatches: [{ start: substrIdx, end: substrIdx + normalizedQuery.length }],
    };
  }

  // Fuzzy subsequence match across label characters.
  const matchedIndices: number[] = [];
  let cursor = 0;
  for (let i = 0; i < normalizedQuery.length; i += 1) {
    const found = lowerLabel.indexOf(normalizedQuery[i]!, cursor);
    if (found < 0) {
      matchedIndices.length = 0;
      break;
    }
    matchedIndices.push(found);
    cursor = found + 1;
  }
  if (matchedIndices.length === normalizedQuery.length) {
    return { rank: 3, labelMatches: mergeMatchRanges(matchedIndices) };
  }

  for (const field of item.searchFields) {
    if (field.toLowerCase().includes(normalizedQuery)) {
      return { rank: 4 };
    }
  }
  return null;
}

/**
 * Filters, ranks, and orders attachment options for Paseo's `above-input` popover
 * (best match last so it sits closest to the composer and is selected first).
 */
export function filterAttachmentMentionItems(
  items: readonly AttachmentMentionItem[],
  query: string,
): AttachmentAutocompleteOption[] {
  const normalized = query.trim().toLowerCase();
  const scored: Array<{ item: AttachmentMentionItem; rank: number; labelMatches?: MatchRange[] }> =
    [];

  for (const item of items) {
    const match = scoreItem(item, normalized);
    if (match) {
      scored.push({ item, rank: match.rank, labelMatches: match.labelMatches });
    }
  }

  // Tie-break equal-rank matches newest-first before reversing so the above-input popover
  // displays #1 at the top down to the most recent attachment (#N) at the bottom (selected first).
  scored.sort((a, b) => a.rank - b.rank || b.item.index - a.item.index);

  return scored.reverse().map(({ item, labelMatches }) => ({
    id: item.id,
    label: item.label,
    icon: item.icon,
    labelMatches,
    description: item.detail,
    tag: item.tag,
    insertToken: item.insertToken,
  }));
}

export function applyAttachmentTagReplacement(input: {
  text: string;
  mention: MentionRange;
  insertToken: string;
}): { text: string; cursor: number } {
  const before = input.text.slice(0, input.mention.start);
  const after = input.text.slice(input.mention.end);
  const hasLeadingSpaceAfter = after.startsWith(" ");
  const spacer = hasLeadingSpaceAfter ? "" : " ";
  const nextText = `${before}${input.insertToken}${spacer}${after}`;
  const cursor = input.mention.start + input.insertToken.length + 1;
  return { text: nextText, cursor };
}

function attachmentIdentityKey(raw: unknown, item: AttachmentMentionItem): string {
  const rec = asRecord(raw);
  if (!rec) return `item:${item.label}:${item.tone}`;
  const kind = stringOrEmpty(rec.kind);
  if (kind === "image") {
    const meta = asRecord(rec.metadata);
    const id = stringOrEmpty(meta?.id);
    if (id) return `image:${id}`;
    return `image:${stringOrEmpty(meta?.fileName)}:${stringOrEmpty(meta?.mimeType)}`;
  }
  if (kind === "file") {
    const att = asRecord(rec.attachment);
    const id = stringOrEmpty(att?.id);
    if (id) return `file:${id}`;
    return `file:${stringOrEmpty(att?.fileName)}:${stringOrEmpty(att?.path)}`;
  }
  if (kind === "workspace_file") {
    const sel = asRecord(rec.selection);
    const selKey =
      sel?.kind === "line_range" && typeof sel.startLine === "number" && typeof sel.endLine === "number"
        ? `:${sel.startLine}-${sel.endLine}`
        : "";
    return `workspace:${stringOrEmpty(rec.path)}${selKey}`;
  }
  if (kind === "plugin_resource") {
    const inner = asRecord(rec.item);
    return `plugin:${stringOrEmpty(rec.pluginId)}:${stringOrEmpty(rec.sourceId)}:${stringOrEmpty(inner?.id) || item.label}`;
  }
  if (kind === "agent_attachment") {
    const wire = asRecord(rec.attachment);
    if (!wire) return `agent:${item.label}`;
    const wireType = stringOrEmpty(wire.type);
    if (wireType === "uploaded_file") {
      return `wire-file:${stringOrEmpty(wire.id) || stringOrEmpty(wire.fileName)}`;
    }
    if (wireType === "text") {
      return `wire-text:${stringOrEmpty(wire.title)}:${stringOrEmpty(wire.text)}`;
    }
    if (
      wireType === "forge_issue" ||
      wireType === "github_issue" ||
      wireType === "forge_change_request" ||
      wireType === "github_pr"
    ) {
      const number = typeof wire.number === "number" ? String(wire.number) : "";
      return `wire-forge:${wireType}:${number}:${stringOrEmpty(wire.title)}`;
    }
    return `wire:${wireType}:${stringOrEmpty(wire.title) || item.label}`;
  }
  if (
    kind === "forge_issue" ||
    kind === "github_issue" ||
    kind === "forge_change_request" ||
    kind === "github_pr"
  ) {
    const inner = asRecord(rec.item);
    const number = typeof inner?.number === "number" ? String(inner.number) : "";
    return `forge:${kind}:${number}:${stringOrEmpty(inner?.title)}`;
  }
  if (kind === "browser_element") {
    const att = asRecord(rec.attachment);
    return `browser:${stringOrEmpty(att?.tag)}:${stringOrEmpty(att?.selector)}`;
  }
  if (kind === "review") {
    const count = typeof rec.commentCount === "number" ? rec.commentCount : 0;
    return `review:${count}`;
  }
  if (kind === "chat_history") {
    const att = asRecord(rec.attachment);
    return `chat-history:${stringOrEmpty(rec.id) || stringOrEmpty(att?.title)}`;
  }
  return `${kind}:${item.label}:${item.tone}`;
}

export interface AttachmentMentionDiff {
  removedTokens: Set<string>;
  renamedTokens: Map<string, string>;
}

/**
 * Matches previous attachments against current attachments by object identity first,
 * then by stable semantic fingerprint, returning tokens whose attachments were deleted
 * and surviving tokens whose disambiguation label shifted as a result.
 */
export function diffAttachmentMentions(input: {
  prevAttachments: readonly unknown[];
  prevItems: readonly AttachmentMentionItem[];
  nextAttachments: readonly unknown[];
  nextItems: readonly AttachmentMentionItem[];
}): AttachmentMentionDiff {
  const { prevAttachments, prevItems, nextAttachments, nextItems } = input;
  const matchedPrev = new Array<number>(prevItems.length).fill(-1);
  const matchedNext = new Array<boolean>(nextItems.length).fill(false);

  // Pass 1: exact object reference match (handles Paseo's filter-by-index removal directly).
  for (let p = 0; p < prevItems.length; p += 1) {
    const prevRaw = prevAttachments[prevItems[p]!.index - 1];
    if (!prevRaw || typeof prevRaw !== "object") continue;
    for (let n = 0; n < nextItems.length; n += 1) {
      if (matchedNext[n]) continue;
      if (nextAttachments[nextItems[n]!.index - 1] === prevRaw) {
        matchedPrev[p] = n;
        matchedNext[n] = true;
        break;
      }
    }
  }

  // Pass 2: semantic fingerprint fallback for cloned or re-wrapped attachment objects.
  const nextKeyByIdx = nextItems.map((item) =>
    attachmentIdentityKey(nextAttachments[item.index - 1], item),
  );
  for (let p = 0; p < prevItems.length; p += 1) {
    if (matchedPrev[p] !== -1) continue;
    const prevKey = attachmentIdentityKey(prevAttachments[prevItems[p]!.index - 1], prevItems[p]!);
    for (let n = 0; n < nextItems.length; n += 1) {
      if (matchedNext[n]) continue;
      if (nextKeyByIdx[n] === prevKey) {
        matchedPrev[p] = n;
        matchedNext[n] = true;
        break;
      }
    }
  }

  const unchangedSurvivingTokens = new Set<string>();
  const renamedTokens = new Map<string, string>();
  const removedTokens = new Set<string>();

  for (let p = 0; p < prevItems.length; p += 1) {
    const prevToken = prevItems[p]!.insertToken;
    const prevUnquoted = stripQuotesFromAtToken(prevToken);
    const n = matchedPrev[p]!;
    if (n === -1) {
      removedTokens.add(prevToken);
      if (prevUnquoted !== prevToken) removedTokens.add(prevUnquoted);
    } else {
      const nextToken = nextItems[n]!.insertToken;
      const nextUnquoted = stripQuotesFromAtToken(nextToken);
      if (prevToken === nextToken) {
        unchangedSurvivingTokens.add(prevToken);
        if (prevUnquoted !== prevToken) unchangedSurvivingTokens.add(prevUnquoted);
      } else {
        renamedTokens.set(prevToken, nextToken);
        if (prevUnquoted !== prevToken) {
          renamedTokens.set(prevUnquoted, nextUnquoted);
        }
      }
    }
  }

  // Never drop a token if another surviving attachment still claims the exact same token.
  for (const token of unchangedSurvivingTokens) {
    removedTokens.delete(token);
  }
  for (const token of renamedTokens.keys()) {
    removedTokens.delete(token);
  }

  return { removedTokens, renamedTokens };
}

interface TextEditOp {
  origStart: number;
  origEnd: number;
  replLen: number;
}

function mapOffsetThroughEdits(
  offset: number,
  edits: readonly TextEditOp[],
  nextLength: number,
): number {
  let delta = 0;
  for (const edit of edits) {
    if (offset <= edit.origStart) {
      break;
    }
    if (offset >= edit.origEnd) {
      delta += edit.replLen - (edit.origEnd - edit.origStart);
      continue;
    }
    return Math.max(0, Math.min(edit.origStart + delta + edit.replLen, nextLength));
  }
  return Math.max(0, Math.min(offset + delta, nextLength));
}

const PUNCTUATION_AFTER_PILL_RE = /^[,.;:!?)\]}>]$/;

/**
 * Strips every inline pill belonging to deleted attachments in a single left-to-right pass,
 * collapses duplicate spaces left behind, rewrites shifted disambiguation tokens on survivors,
 * and maps the text selection cleanly through the edits.
 */
export function applyAttachmentRemovalToText(input: {
  text: string;
  selection?: { start: number; end: number };
  prevItems: readonly AttachmentMentionItem[];
  removedTokens: ReadonlySet<string>;
  renamedTokens: ReadonlyMap<string, string>;
}): { text: string; selection: { start: number; end: number }; changed: boolean } {
  const { text, prevItems, removedTokens, renamedTokens } = input;
  const fallbackSel = input.selection ?? { start: text.length, end: text.length };

  if (!text || (removedTokens.size === 0 && renamedTokens.size === 0)) {
    return { text, selection: fallbackSel, changed: false };
  }

  const prevLookup = buildComposerPillLookup(prevItems);
  const ranges = findPillRanges(text, prevLookup);
  if (ranges.length === 0) {
    return { text, selection: fallbackSel, changed: false };
  }

  let out = "";
  let cursor = 0;
  const edits: TextEditOp[] = [];
  const pushDeletion = (origStart: number, origEnd: number): void => {
    const prev = edits[edits.length - 1];
    if (prev && prev.replLen === 0 && prev.origEnd === origStart) {
      prev.origEnd = origEnd;
      return;
    }
    edits.push({ origStart, origEnd, replLen: 0 });
  };

  for (const range of ranges) {
    if (range.start < cursor) continue;

    if (removedTokens.has(range.rawToken)) {
      if (range.start > cursor) {
        out += text.slice(cursor, range.start);
      }
      const prevOutChar = out.length > 0 ? out[out.length - 1]! : "";
      const nextInChar = range.end < text.length ? text[range.end]! : "";

      if (
        nextInChar === " " &&
        (prevOutChar === "" || prevOutChar === " " || prevOutChar === "\n" || prevOutChar === "\t")
      ) {
        pushDeletion(range.start, range.end + 1);
        cursor = range.end + 1;
      } else if (
        prevOutChar === " " &&
        (nextInChar === "" || nextInChar === "\n" || PUNCTUATION_AFTER_PILL_RE.test(nextInChar))
      ) {
        out = out.slice(0, -1);
        const lastEdit = edits[edits.length - 1];
        if (lastEdit && lastEdit.replLen === 0 && lastEdit.origEnd === range.start) {
          lastEdit.origStart -= 1;
          lastEdit.origEnd = range.end;
        } else {
          pushDeletion(range.start - 1, range.end);
        }
        cursor = range.end;
      } else {
        pushDeletion(range.start, range.end);
        cursor = range.end;
      }
      continue;
    }

    const renamed = renamedTokens.get(range.rawToken);
    if (renamed !== undefined) {
      if (range.start > cursor) {
        out += text.slice(cursor, range.start);
      }
      out += renamed;
      edits.push({ origStart: range.start, origEnd: range.end, replLen: renamed.length });
      cursor = range.end;
    }
  }

  if (edits.length === 0) {
    return { text, selection: fallbackSel, changed: false };
  }

  if (cursor < text.length) {
    out += text.slice(cursor);
  }

  const nextStart = mapOffsetThroughEdits(fallbackSel.start, edits, out.length);
  const nextEnd = mapOffsetThroughEdits(fallbackSel.end, edits, out.length);

  return {
    text: out,
    selection: { start: nextStart, end: Math.max(nextStart, nextEnd) },
    changed: out !== text,
  };
}

/**
 * Strips surrounding quotes from known `@"..."` attachment tokens for native mobile inputs so pills
 * render cleanly as `@file name.png` without visible quotes, inserting a space if glued to following text.
 */
export function stripQuotesFromKnownPills(input: {
  text: string;
  lookup: ReadonlyMap<string, PillDescriptor>;
  activeMention?: MentionRange | null;
  selection?: { start: number; end: number };
}): { text: string; selection: { start: number; end: number }; changed: boolean } {
  const { text, lookup, activeMention } = input;
  const fallbackSel = input.selection ?? { start: text.length, end: text.length };
  if (!text || lookup.size === 0 || !text.includes('@"')) {
    return { text, selection: fallbackSel, changed: false };
  }

  const ranges = findPillRanges(text, lookup, { activeMention });
  if (ranges.length === 0) {
    return { text, selection: fallbackSel, changed: false };
  }

  let out = "";
  let cursor = 0;
  const edits: TextEditOp[] = [];

  for (const range of ranges) {
    if (range.start < cursor) continue;
    if (range.rawToken === range.displayLabel || !range.rawToken.startsWith('@"')) continue;
    if (range.start > cursor) {
      out += text.slice(cursor, range.start);
    }
    const nextChar = range.end < text.length ? text[range.end]! : "";
    const needsSpacer = nextChar.length > 0 && !isValidBoundaryAfterToken(text, range.end, range.displayLabel);
    const replacement = needsSpacer ? `${range.displayLabel} ` : range.displayLabel;
    out += replacement;
    edits.push({ origStart: range.start, origEnd: range.end, replLen: replacement.length });
    cursor = range.end;
  }

  if (edits.length === 0) {
    return { text, selection: fallbackSel, changed: false };
  }
  if (cursor < text.length) {
    out += text.slice(cursor);
  }

  const nextStart = mapOffsetThroughEdits(fallbackSel.start, edits, out.length);
  const nextEnd = mapOffsetThroughEdits(fallbackSel.end, edits, out.length);
  return {
    text: out,
    selection: { start: nextStart, end: Math.max(nextStart, nextEnd) },
    changed: out !== text,
  };
}

// Strips legacy EN/EM spaces left over from older Attachly drafts so text stays canonical ASCII.
const NATIVE_PILL_SPACE_RE = /[\u2002\u2003]/g;

export function stripNativePillSpaces(text: string): string {
  if (!text || (!text.includes("\u2003") && !text.includes("\u2002"))) return text;
  return text.replace(NATIVE_PILL_SPACE_RE, " ");
}
