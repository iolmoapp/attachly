import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { getAgentMessageAttachmentsRpc } from "../shared/contracts";
import {
  extractPromptTextAttachments,
  parseWorkspaceFileWireAttachment,
  splitFlattenedPromptAttachments,
  stripLeadingChatHistorySummaries,
  type WireTextAttachment,
} from "../shared/mentions";

type MessageAttachmentsOutput = RpcOutput<typeof getAgentMessageAttachmentsRpc>;

const MAX_SWITCH_ATTACHMENT_CONTEXT_CHARS = 16_000;
const PRE_SWITCH_TAIL_LIMIT = 80;

function isExistingDirectory(filePath: string): boolean {
  try {
    return statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

function extractRowTextAttachments(
  item: Record<string, unknown>,
  providerPromptText: string | null,
): { displayText: string; cleanText: string; attachments: WireTextAttachment[] } {
  const displayText = typeof item.text === "string" ? item.text : "";
  let cleanText = stripLeadingChatHistorySummaries(displayText);
  let attachments: WireTextAttachment[] = extractPromptTextAttachments(
    displayText,
    providerPromptText,
  );

  // Graceful fallback for older forked/imported rows whose attachment blocks were flattened into item.text.
  if (attachments.length === 0 && displayText) {
    const split = splitFlattenedPromptAttachments(displayText);
    if (split && split.attachments.length > 0) {
      cleanText = split.cleanText;
      attachments = split.attachments;
    }
  }

  // Also include any structured text attachments persisted directly on item.attachments.
  if (Array.isArray(item.attachments) && item.attachments.length > 0) {
    const seen = new Set(attachments.map((a) => a.text.trim()));
    for (const raw of item.attachments) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
      const rec = raw as Record<string, unknown>;
      if (rec.type !== "text" || typeof rec.text !== "string") continue;
      const trimmed = rec.text.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      attachments.push({
        type: "text",
        mimeType: "text/plain",
        title: typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : "Text",
        text: trimmed,
      });
    }
  }

  return { displayText, cleanText, attachments };
}

/**
 * Reads Paseo's local SQLite timeline read-only for one agent to reconstruct text attachments
 * (workspace folders/files, dragged file links with line ranges, and message quotes) persisted in
 * `providerPromptText` that Paseo's timeline wire schema omits on reload, fork, or harness switch.
 */
export async function getAgentMessageAttachments({
  agentId,
}: RpcInput<typeof getAgentMessageAttachmentsRpc>): Promise<MessageAttachmentsOutput> {
  const trimmedId = agentId.trim();
  if (!trimmedId) {
    return { records: [], folderPaths: [] };
  }

  const paseoHome = process.env.PASEO_HOME ?? path.join(homedir(), ".paseo");
  const dbPath = path.join(paseoHome, "paseo.db");
  if (!existsSync(dbPath)) {
    return { records: [], folderPaths: [] };
  }

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 2000 });
    const scope = db
      .prepare("SELECT id FROM timeline_scopes WHERE agent_id = ? AND subagent_id IS NULL")
      .get(trimmedId) as { id?: number } | undefined;
    if (!scope || typeof scope.id !== "number") {
      return { records: [], folderPaths: [] };
    }

    const rows = db
      .prepare(
        "SELECT row FROM timeline_rows WHERE scope_id = ? AND item_type = 'user_message' AND retired_by IS NULL ORDER BY seq_start ASC",
      )
      .all(scope.id) as Array<{ row?: string }>;

    const records: MessageAttachmentsOutput["records"] = [];
    const folderPaths = new Set<string>();

    for (const entry of rows) {
      if (typeof entry.row !== "string") continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(entry.row) as Record<string, unknown>;
      } catch {
        continue;
      }
      const item = parsed.item as Record<string, unknown> | undefined;
      if (!item || typeof item !== "object" || item.type !== "user_message") continue;

      const providerPromptText =
        typeof parsed.providerPromptText === "string" ? parsed.providerPromptText : null;
      const { displayText, cleanText, attachments } = extractRowTextAttachments(
        item,
        providerPromptText,
      );
      if (attachments.length === 0) continue;

      for (const att of attachments) {
        const parsedWs = parseWorkspaceFileWireAttachment(
          att as unknown as Record<string, unknown>,
        );
        if (
          parsedWs &&
          parsedWs.startLine === undefined &&
          (parsedWs.path.endsWith("/") || isExistingDirectory(parsedWs.path))
        ) {
          folderPaths.add(parsedWs.path);
        }
      }

      const rawTs = typeof parsed.timestamp === "string" ? Date.parse(parsed.timestamp) : NaN;
      records.push({
        messageId: typeof item.messageId === "string" ? item.messageId : null,
        clientMessageId: typeof item.clientMessageId === "string" ? item.clientMessageId : null,
        providerMessageId:
          typeof parsed.providerMessageId === "string" ? parsed.providerMessageId : null,
        timestampMs: Number.isFinite(rawTs) ? rawTs : null,
        displayText,
        cleanText,
        attachments,
      });
    }

    return {
      records,
      folderPaths: Array.from(folderPaths),
    };
  } catch {
    return { records: [], folderPaths: [] };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close failures on read-only handle.
    }
  }
}

/**
 * Builds a compact read-only system-prompt supplement for a newly opened post-switch harness
 * session when pre-switch user messages had workspace file/folder/quote attachments that Paseo's
 * `<chat-history-summary>` omitted (because Paseo curates handoff from `item.text` only).
 */
export function getPreSwitchAttachmentContextForOpen(agentId: string): string | null {
  const trimmedId = agentId.trim();
  if (!trimmedId) return null;

  const paseoHome = process.env.PASEO_HOME ?? path.join(homedir(), ".paseo");
  const dbPath = path.join(paseoHome, "paseo.db");
  if (!existsSync(dbPath)) return null;

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 2000 });
    const scope = db
      .prepare(
        "SELECT id, active_segment_start_seq FROM timeline_scopes WHERE agent_id = ? AND subagent_id IS NULL",
      )
      .get(trimmedId) as { id?: number; active_segment_start_seq?: number } | undefined;
    if (
      !scope ||
      typeof scope.id !== "number" ||
      typeof scope.active_segment_start_seq !== "number" ||
      scope.active_segment_start_seq <= 0
    ) {
      return null;
    }

    const rows = db
      .prepare(
        "SELECT row FROM timeline_rows WHERE scope_id = ? AND seq_start < ? AND item_type = 'user_message' AND retired_by IS NULL ORDER BY seq_start DESC LIMIT ?",
      )
      .all(scope.id, scope.active_segment_start_seq, PRE_SWITCH_TAIL_LIMIT) as Array<{
      row?: string;
    }>;
    if (rows.length === 0) return null;

    rows.reverse();
    const sections: string[] = [];

    for (const entry of rows) {
      if (typeof entry.row !== "string") continue;
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(entry.row) as Record<string, unknown>;
      } catch {
        continue;
      }
      if (parsed.rejected === true) continue;
      const item = parsed.item as Record<string, unknown> | undefined;
      if (!item || typeof item !== "object" || item.type !== "user_message") continue;

      const providerPromptText =
        typeof parsed.providerPromptText === "string" ? parsed.providerPromptText : null;
      const { cleanText, attachments } = extractRowTextAttachments(item, providerPromptText);
      if (attachments.length === 0) continue;

      const preview = cleanText.replace(/\s+/g, " ").trim().slice(0, 140);
      const header = preview ? `For pre-switch user message "${preview}":` : "For pre-switch user message:";
      const body = attachments.map((a) => a.text.trim()).filter(Boolean).join("\n\n");
      if (body) {
        sections.push(`${header}\n${body}`);
      }
    }

    if (sections.length === 0) return null;

    // Keep the most recent pre-switch attachment blocks within a bounded character budget.
    const kept: string[] = [];
    let used = 0;
    for (let i = sections.length - 1; i >= 0; i -= 1) {
      const block = sections[i]!;
      const cost = block.length + (kept.length > 0 ? 2 : 0);
      if (used + cost > MAX_SWITCH_ATTACHMENT_CONTEXT_CHARS) {
        if (kept.length === 0) {
          kept.push(block.slice(0, MAX_SWITCH_ATTACHMENT_CONTEXT_CHARS));
        }
        break;
      }
      kept.push(block);
      used += cost;
    }
    kept.reverse();

    return [
      "<attachly-switch-attachments>",
      "Attachments (workspace files, line ranges, folders, and quoted snippets) referenced by pre-switch user messages that were omitted from <chat-history-summary>:",
      "",
      kept.join("\n\n"),
      "</attachly-switch-attachments>",
    ].join("\n");
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close failures on read-only handle.
    }
  }
}
