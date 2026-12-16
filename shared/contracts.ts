import { defineRpc } from "@getpaseo/plugin";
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
