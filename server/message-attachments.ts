import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { RpcInput, RpcOutput } from "@getpaseo/plugin";
import type { getAgentMessageAttachmentsRpc } from "../shared/contracts";
import {
  extractPromptTextAttachments,
  extractWorkspacePathFromAttachment,
  splitFlattenedPromptAttachments,
  type WireTextAttachment,
} from "../shared/mentions";

type MessageAttachmentsOutput = RpcOutput<typeof getAgentMessageAttachmentsRpc>;

function isExistingDirectory(filePath: string): boolean {
  try {
    return statSync(filePath).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Reads Paseo's local SQLite timeline read-only for one agent to reconstruct text attachments
 * (workspace folders/files and message quotes) persisted in `providerPromptText` that Paseo's
 * timeline wire schema omits on reload or session import.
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

      const displayText = typeof item.text === "string" ? item.text : "";
      const providerPromptText =
        typeof parsed.providerPromptText === "string" ? parsed.providerPromptText : null;

      let cleanText = displayText;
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

      if (attachments.length === 0) continue;

      for (const att of attachments) {
        const wsPath = extractWorkspacePathFromAttachment(
          att as unknown as Record<string, unknown>,
        );
        if (wsPath && (wsPath.endsWith("/") || isExistingDirectory(wsPath))) {
          folderPaths.add(wsPath);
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
