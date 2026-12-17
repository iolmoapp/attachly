import type { PluginClientContext } from "@getpaseo/plugin/client";
import { installAttachlyController } from "./client/controller";
import {
  rememberWorkspaceRoot,
  setAgentMessageAttachmentsFetcher,
  setAttachlyIconUri,
} from "./client/folder-registry";
import { AttachlyShowcaseScreen } from "./client/settings-showcase";
import { getAgentMessageAttachmentsRpc, getListingAssetsRpc } from "./shared/contracts";

export default function contribute(client: PluginClientContext) {
  let disposed = false;
  const cleanups: Array<() => void> = [];

  setAgentMessageAttachmentsFetcher((agentId) =>
    client.rpc(getAgentMessageAttachmentsRpc, { agentId }),
  );
  cleanups.push(() => {
    setAgentMessageAttachmentsFetcher(null);
  });

  // Preload icon so Settings -> Plugins replaces the placeholder "A" tile immediately.
  void client
    .rpc(getListingAssetsRpc, {})
    .then((assets) => {
      if (!disposed && assets.iconUri) {
        setAttachlyIconUri(assets.iconUri);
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
