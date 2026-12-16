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
}

export interface PillRange {
  start: number;
  end: number;
  rawToken: string;
  displayLabel: string;
  tone: PillTone;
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
    };

const INVALID_SLASH_QUERY_CHARS = /[/\s\n\r\t"']/;
const INVALID_MENTION_QUERY_CHARS = /[\s\n\r\t"'<>]/;
const QUOTED_MESSAGE_PREFIX_RE = /^Quoted from (assistant message|user message|conversation):\n([\s\S]+)$/;
const MAX_QUOTE_TITLE_LENGTH = 36;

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

export function buildMessageQuoteTitle(rawText: string): string {
  const normalized = rawText.replace(/\s+/g, " ").replace(/"/g, "'").trim();
  if (!normalized) return "Selected text";
  if (normalized.length <= MAX_QUOTE_TITLE_LENGTH) return normalized;
  const sliced = normalized.slice(0, MAX_QUOTE_TITLE_LENGTH - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const cut = lastSpace >= Math.floor(MAX_QUOTE_TITLE_LENGTH * 0.55) ? sliced.slice(0, lastSpace) : sliced;
  return `${cut.trimEnd()}…`;
}

export function formatQuoteSubtitle(source: MessageQuoteSource): string {
  if (source === "assistant") return "Assistant quote";
  if (source === "user") return "User quote";
  return "Quote";
}

export function parseMessageQuoteText(text: string): { source: MessageQuoteSource; body: string } | null {
  const match = QUOTED_MESSAGE_PREFIX_RE.exec(text);
  if (!match) return null;
  const label = match[1];
  const body = match[2] ?? "";
  const source: MessageQuoteSource =
    label === "assistant message" ? "assistant" : label === "user message" ? "user" : "message";
  return { source, body };
}

export function buildMessageQuoteAttachment(input: {
  text: string;
  source: MessageQuoteSource;
}): MessageQuoteAgentAttachment | null {
  const cleaned = input.text.trim();
  if (!cleaned) return null;
  const header =
    input.source === "assistant"
      ? "Quoted from assistant message:"
      : input.source === "user"
        ? "Quoted from user message:"
        : "Quoted from conversation:";
  return {
    kind: "agent_attachment",
    attachment: {
      type: "text",
      mimeType: "text/plain",
      title: buildMessageQuoteTitle(cleaned),
      text: `${header}\n${cleaned}`,
    },
  };
}

export function appendMessageQuoteAttachment<T>(
  current: readonly T[],
  next: MessageQuoteAgentAttachment,
): T[] {
  const duplicate = current.some((candidate) => {
    const rec = asRecord(candidate);
    if (!rec || rec.kind !== "agent_attachment") return false;
    const wire = asRecord(rec.attachment);
    return wire?.type === "text" && wire.text === next.attachment.text;
  });
  if (duplicate) return current as T[];
  return [...current, next as unknown as T];
}

interface RawAttachmentEntry {
  id: string;
  index: number;
  label: string;
  detail: string;
  disambiguationPath?: string;
  tag?: string;
  icon: AttachmentAutocompleteIcon;
  tone: PillTone;
  searchFields: string[];
}

function describeWireAgentAttachment(
  wire: Record<string, unknown>,
  num: number,
  imageCounter: { count: number },
  folderPaths: ReadonlySet<string>,
): RawAttachmentEntry {
  const wireType = stringOrEmpty(wire.type);
  if (wireType === "uploaded_file") {
    const fileName = stringOrEmpty(wire.fileName) || `File ${num}`;
    const isImg = wire.role === "image";
    if (isImg) imageCounter.count += 1;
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
      const title = stringOrEmpty(wire.title) || buildMessageQuoteTitle(quote.body);
      const subtitle = formatQuoteSubtitle(quote.source);
      return {
        id: `quote:${num}:${title}`,
        index: num,
        label: title,
        detail: `#${num} · ${subtitle}`,
        tag: "Quote",
        icon: "file",
        tone: "quote",
        searchFields: [title, quote.body.slice(0, 160), "quote", subtitle, quote.source, `#${num}`, String(num)],
      };
    }

    const wsMatch = /^Workspace file: (.+?)(?:\nLines: (\d+)-(\d+))?$/.exec(text);
    const wsPath = wsMatch?.[1];
    const lineSuffix = wsMatch?.[2] && wsMatch?.[3] ? `:${wsMatch[2]}-${wsMatch[3]}` : "";
    const baseTitle = stringOrEmpty(wire.title) || (wsPath ? baseNameOf(wsPath) : `Text ${num}`);
    const label =
      wsPath && lineSuffix && !baseTitle.endsWith(lineSuffix) ? `${baseTitle}${lineSuffix}` : baseTitle;
    const isFolder = Boolean(wsPath && (folderPaths.has(wsPath) || wsPath.endsWith("/")));
    return {
      id: `restored-text:${num}`,
      index: num,
      label,
      detail: `#${num} · ${wsPath ? `${wsPath}${lineSuffix}` : "Text attachment"}`,
      disambiguationPath: wsPath ? `${wsPath}${lineSuffix}` : undefined,
      tag: isFolder ? "Folder" : (extensionBadge(baseTitle) ?? "Text"),
      icon: isFolder ? "directory" : "file",
      tone: isFolder ? "directory" : "file",
      searchFields: [label, wsPath ?? "", isFolder ? "folder directory" : "file", `#${num}`, String(num)],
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
  imageCounter: { count: number },
  folderPaths: ReadonlySet<string>,
): RawAttachmentEntry | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const kind = stringOrEmpty(rec.kind);
  const num = index + 1;

  if (kind === "image") {
    imageCounter.count += 1;
    const meta = asRecord(rec.metadata);
    const fileName = stringOrEmpty(meta?.fileName);
    const mime = stringOrEmpty(meta?.mimeType);
    const subtype = mime.includes("/") ? mime.split("/")[1]?.toUpperCase() : "";
    const label = fileName || `Image ${imageCounter.count}`;
    return {
      id: `image:${stringOrEmpty(meta?.id) || num}`,
      index: num,
      label,
      detail: `#${num} · Image`,
      tag: (fileName ? extensionBadge(fileName) : undefined) || subtype || "Image",
      icon: "file",
      tone: "file",
      searchFields: [label, `image ${imageCounter.count}`, `#${num}`, String(num), mime],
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
    const isFolder = folderPaths.has(path) || path.endsWith("/");
    const sel = asRecord(rec.selection);
    const lineSuffix =
      sel?.kind === "line_range" && typeof sel.startLine === "number" && typeof sel.endLine === "number"
        ? `:${sel.startLine}-${sel.endLine}`
        : "";
    const label = `${baseNameOf(path)}${lineSuffix}`;
    return {
      id: `workspace:${path}${lineSuffix}:${num}`,
      index: num,
      label,
      detail: `#${num} · ${path}${lineSuffix}`,
      disambiguationPath: `${path}${lineSuffix}`,
      tag: isFolder ? "Folder" : (extensionBadge(path) ?? "File"),
      icon: isFolder ? "directory" : "file",
      tone: isFolder ? "directory" : "file",
      searchFields: [label, path, isFolder ? "folder directory" : "file", `#${num}`, String(num)],
    };
  }

  if (kind === "plugin_resource") {
    const item = asRecord(rec.item);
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
    return describeWireAgentAttachment(wire, num, imageCounter, folderPaths);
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

  return rawItems.map((item) => {
    const hasLabelCollision = (labelCounts.get(item.label.toLowerCase()) ?? 0) > 1;
    let tokenBase = item.label;
    if (hasLabelCollision) {
      const distinctPath =
        item.disambiguationPath &&
        (pathCounts.get(item.disambiguationPath.toLowerCase()) ?? 0) === 1;
      tokenBase = distinctPath ? item.disambiguationPath! : `${item.label} (#${item.index})`;
    }
    return {
      id: item.id,
      index: item.index,
      label: item.label,
      detail: item.detail,
      tag: item.tag,
      icon: item.icon,
      tone: item.tone,
      insertToken: formatAtTag(tokenBase),
      searchFields: item.searchFields.filter(Boolean),
    };
  });
}

export function buildAttachmentMentionItems(
  attachments: readonly unknown[],
  folderPaths: ReadonlySet<string>,
): AttachmentMentionItem[] {
  const imageCounter = { count: 0 };
  const rawItems: RawAttachmentEntry[] = [];
  for (let i = 0; i < attachments.length; i += 1) {
    const described = describeAttachment(attachments[i], i, imageCounter, folderPaths);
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
    if (!map.has(rawToken)) {
      map.set(rawToken, {
        rawToken,
        displayLabel: stripQuotesFromAtToken(rawToken),
        tone: item.tone,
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
  const imageCounter = { count: 0 };
  const rawItems: RawAttachmentEntry[] = [];
  let idx = 0;

  for (const img of images) {
    idx += 1;
    imageCounter.count += 1;
    const rec = asRecord(img);
    const fileName = stringOrEmpty(rec?.fileName);
    const label = fileName || `Image ${imageCounter.count}`;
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
    rawItems.push(describeWireAgentAttachment(rec, idx, imageCounter, folderPaths));
  }

  const finalized = finalizeMentionItems(rawItems);
  const map = buildComposerPillLookup(finalized);

  // Also register bare labels (without (#N) disambiguation) in case attachments reordered on wire.
  for (const item of finalized) {
    const plainToken = formatAtTag(item.label);
    if (!map.has(plainToken)) {
      map.set(plainToken, {
        rawToken: plainToken,
        displayLabel: stripQuotesFromAtToken(plainToken),
        tone: item.tone,
      });
    }
  }
  return map;
}

function isValidBoundaryBeforeAt(text: string, index: number): boolean {
  if (index <= 0) return true;
  return !/[\w+]/.test(text[index - 1] ?? "");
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
  return aStart <= bEnd && bStart <= aEnd;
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

    if (!isValidBoundaryBeforeAt(text, atIndex)) {
      i = atIndex + 1;
      continue;
    }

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
 * or immediately after its auto-inserted trailing space at line end / right after insertion.
 */
export function computePillBackspaceDeletion(input: {
  text: string;
  cursor: number;
  pills: readonly PillRange[];
  justInsertedEnd?: number | null;
}): { text: string; cursor: number } | null {
  const { text, cursor, pills, justInsertedEnd } = input;
  if (cursor <= 0 || pills.length === 0) return null;

  for (const pill of pills) {
    if (cursor === pill.end || (cursor > pill.start && cursor < pill.end)) {
      return {
        text: text.slice(0, pill.start) + text.slice(pill.end),
        cursor: pill.start,
      };
    }
    if (
      cursor === pill.end + 1 &&
      text[pill.end] === " " &&
      (justInsertedEnd === cursor || cursor === text.length || text[cursor] === "\n")
    ) {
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

  scored.sort((a, b) => a.rank - b.rank || a.item.index - b.item.index);

  // Reverse so rank #1 appears at the bottom nearest the composer input (matching Paseo's Autocomplete).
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
