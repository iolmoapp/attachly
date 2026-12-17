import type { PluginServerContext } from "@getpaseo/plugin/server";
import { getListingAssets } from "./server/assets";
import { getAgentMessageAttachments } from "./server/message-attachments";
import { getAgentMessageAttachmentsRpc, getListingAssetsRpc } from "./shared/contracts";

export default function contribute(server: PluginServerContext) {
  server.handle(getListingAssetsRpc, getListingAssets);
  server.handle(getAgentMessageAttachmentsRpc, getAgentMessageAttachments);
  return () => {};
}
