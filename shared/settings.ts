import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const quoteButtonPositionSchema = z.enum(["below", "above"]);
export type QuoteButtonPosition = z.infer<typeof quoteButtonPositionSchema>;

export const attachlySettings = defineSettings({
  id: "preferences",
  scope: "host",
  version: 1,
  schema: z.object({
    quoteButtonPosition: quoteButtonPositionSchema.default("below"),
    dragTabToAttach: z.boolean().default(false),
  }),
});
