import { PluginAttachmentSearchPayloadSchema, defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

export const listingMediaItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  caption: z.string(),
  uri: z.string(),
});

export const getListingAssetsRpc = defineRpc({
  name: "attachly.listing_assets",
  input: z.object({}),
  output: z.object({
    iconUri: z.string().nullable(),
    media: z.array(listingMediaItemSchema),
    overview: z.string(),
    version: z.string(),
    description: z.string(),
  }),
});

export const wireTextAttachmentSchema = z.object({
  type: z.literal("text"),
  mimeType: z.literal("text/plain"),
  title: z.string(),
  text: z.string(),
});

export const recoveredMessageAttachmentsRecordSchema = z.object({
  messageId: z.string().nullable(),
  clientMessageId: z.string().nullable(),
  providerMessageId: z.string().nullable(),
  timestampMs: z.number().nullable(),
  displayText: z.string(),
  cleanText: z.string(),
  attachments: z.array(wireTextAttachmentSchema),
});

export const getAgentMessageAttachmentsRpc = defineRpc({
  name: "attachly.message_attachments",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    records: z.array(recoveredMessageAttachmentsRecordSchema),
    folderPaths: z.array(z.string()),
  }),
});

export const searchQuotesRpc = defineRpc({
  name: "attachly.search_quotes",
  input: z.object({
    query: z.string().optional(),
  }),
  output: PluginAttachmentSearchPayloadSchema,
});
