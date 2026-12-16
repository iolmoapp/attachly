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

export interface AttachmentMentionItem {
  id: string;
  index: number;
  label: string;
  detail: string;
  tag?: string;
  icon: AttachmentAutocompleteIcon;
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

const INVALID_SLASH_QUERY_CHARS = /[/\s\n\r\t"']/;
const INVALID_MENTION_QUERY_CHARS = /[\s\n\r\t"'<>]/;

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

interface RawAttachmentEntry {
  id: string;
  index: number;
  label: string;
  detail: string;
  disambiguationPath?: string;
  tag?: string;
  icon: AttachmentAutocompleteIcon;
  searchFields: string[];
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
      searchFields: [title, identifier, subtitle, sourceTitle, `#${num}`, String(num)],
    };
  }

  if (kind === "agent_attachment") {
    const wire = asRecord(rec.attachment);
    const wireType = stringOrEmpty(wire?.type);
    if (wireType === "uploaded_file") {
      const fileName = stringOrEmpty(wire?.fileName) || `File ${num}`;
      const isImg = wire?.role === "image";
      if (isImg) imageCounter.count += 1;
      return {
        id: `restored-file:${stringOrEmpty(wire?.id) || num}`,
        index: num,
        label: fileName,
        detail: `#${num} · ${isImg ? "Image" : "File"}`,
        tag: extensionBadge(fileName) ?? (isImg ? "Image" : "File"),
        icon: "file",
        searchFields: [fileName, stringOrEmpty(wire?.path), `#${num}`, String(num)],
      };
    }
    if (wireType === "text") {
      const text = stringOrEmpty(wire?.text);
      const wsMatch = /^Workspace file: (.+?)(?:\nLines: (\d+)-(\d+))?$/.exec(text);
      const wsPath = wsMatch?.[1];
      const title = stringOrEmpty(wire?.title) || (wsPath ? baseNameOf(wsPath) : `Text ${num}`);
      const isFolder = Boolean(wsPath && folderPaths.has(wsPath));
      return {
        id: `restored-text:${num}`,
        index: num,
        label: title,
        detail: `#${num} · ${wsPath || "Text attachment"}`,
        disambiguationPath: wsPath,
        tag: isFolder ? "Folder" : (extensionBadge(title) ?? "Text"),
        icon: isFolder ? "directory" : "file",
        searchFields: [title, wsPath ?? "", `#${num}`, String(num)],
      };
    }
    const title = stringOrEmpty(wire?.title) || `Attachment ${num}`;
    return {
      id: `restored:${wireType || "item"}:${num}`,
      index: num,
      label: title,
      detail: `#${num} · Attachment`,
      tag: "Attachment",
      icon: "file",
      searchFields: [title, `#${num}`, String(num)],
    };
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
      searchFields: [title, "chat history", `#${num}`, String(num)],
    };
  }

  return null;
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
      insertToken: formatAtTag(tokenBase),
      searchFields: item.searchFields.filter(Boolean),
    };
  });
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
