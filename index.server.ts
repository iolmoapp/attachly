import type { PluginServerContext } from "@getpaseo/plugin/server";
import { getListingAssets } from "./server/assets";
import {
  getAgentMessageAttachments,
  getPreSwitchAttachmentContextForOpen,
} from "./server/message-attachments";
import {
  getAgentMessageAttachmentsRpc,
  getListingAssetsRpc,
  searchQuotesRpc,
} from "./shared/contracts";
import { attachlySettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  server.registerSettings(attachlySettings);
  server.handle(getListingAssetsRpc, getListingAssets);
  server.handle(getAgentMessageAttachmentsRpc, getAgentMessageAttachments);
  server.handle(searchQuotesRpc, async () => ({ items: [] }));

  const stopOpenHook = server.addHook("agent.open.before", async ({ request }) => {
    if (request.background || request.purpose !== "interactive") return;
    const caps = (request as { capabilities?: { appendSystemPrompt?: boolean } }).capabilities;
    if (caps?.appendSystemPrompt === false) return;
    const existing = request.appendSystemPrompt ?? [];
    // Skip when Forkly's scoped context prompt already carries the active turns' attachments.
    if (
      existing.some(
        (block) =>
          block.includes("<forkly-active-context>") ||
          block.includes("<attachly-switch-attachments>"),
      )
    ) {
      return;
    }
    const switchAttachments = getPreSwitchAttachmentContextForOpen(request.agentId);
    if (!switchAttachments) return;
    return {
      ...request,
      appendSystemPrompt: [...existing, switchAttachments],
    };
  });

  return () => {
    stopOpenHook();
  };
}
