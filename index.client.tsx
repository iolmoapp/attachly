import { settingsRpc } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { Platform } from "react-native";
import { installAttachlyController } from "./client/controller";
import {
  ATTACHLY_QUOTE_SOURCE_ID,
  rememberWorkspaceRoot,
  setAgentMessageAttachmentsFetcher,
  setAttachlyIconUri,
  setDragTabToAttach,
  setPluginComposersResolver,
  setQuoteButtonPosition,
} from "./client/folder-registry";
import { AttachlyShowcaseScreen } from "./client/settings-showcase";
import {
  getAgentMessageAttachmentsRpc,
  getListingAssetsRpc,
  searchQuotesRpc,
} from "./shared/contracts";
import { attachlySettings, quoteButtonPositionSchema } from "./shared/settings";

export default function contribute(client: PluginClientContext) {
  let disposed = false;
  const cleanups: Array<() => void> = [];

  setAgentMessageAttachmentsFetcher((agentId) =>
    client.rpc(getAgentMessageAttachmentsRpc, { agentId }),
  );
  cleanups.push(() => {
    setAgentMessageAttachmentsFetcher(null);
  });

  if (typeof client.composers === "function") {
    setPluginComposersResolver((selector) => client.composers(selector));
    cleanups.push(() => {
      setPluginComposersResolver(null);
    });
  }

  // Register lightweight native-mobile quote attachment source so Add to chat works immediately on
  // cold-start via client.composers() even before Composer remounts under Attachly's JSX bridge.
  if (Platform.OS !== "web" && typeof client.addAttachmentSource === "function") {
    cleanups.push(
      client.addAttachmentSource({
        id: ATTACHLY_QUOTE_SOURCE_ID,
        title: "Quote",
        icon: "TextQuote",
        pickerTitle: "Quoted text",
        searchPlaceholder: "Select text in any message and tap Add to chat",
        search: searchQuotesRpc,
      }),
    );
  }

  // Preload icon so Settings -> Plugins replaces the placeholder "A" tile immediately.
  void client
    .rpc(getListingAssetsRpc, {})
    .then((assets) => {
      if (!disposed && assets.iconUri) {
        setAttachlyIconUri(assets.iconUri);
      }
    })
    .catch(() => undefined);

  // Hydrate persisted host preferences (Add to chat placement + drag tabs to attach).
  void client
    .rpc(settingsRpc(attachlySettings.id).read, {})
    .then((result) => {
      if (disposed || result.status !== "ready") return;
      const rawValues = result.values as Record<string, unknown> | null | undefined;
      const parsed = quoteButtonPositionSchema.safeParse(rawValues?.quoteButtonPosition);
      if (parsed.success) {
        setQuoteButtonPosition(parsed.data);
      }
      if (typeof rawValues?.dragTabToAttach === "boolean") {
        setDragTabToAttach(rawValues.dragTabToAttach);
      }
    })
    .catch(() => undefined);

  // Preload workspace cwds so full folder paths resolve even on Files tabs mounted before reload.
  void Promise.resolve()
    .then(async () => {
      const result = await client.paseo.workspaces.list();
      if (disposed) return;
      const list = Array.isArray(result) ? result : [];
      for (const workspace of list) {
        if (workspace && typeof workspace.id === "string" && typeof workspace.cwd === "string") {
          rememberWorkspaceRoot(null, workspace.id, workspace.cwd);
        }
      }
    })
    .catch(() => undefined);

  cleanups.push(installAttachlyController());

  cleanups.push(
    client.addSettingsScreen({
      id: "overview",
      title: "Overview",
      icon: "AtSign",
      Component: AttachlyShowcaseScreen,
    }),
  );

  return () => {
    disposed = true;
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      cleanups[i]!();
    }
  };
}
