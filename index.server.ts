import type { PluginServerContext } from "@getpaseo/plugin/server";
import { getListingAssets } from "./server/assets";
import { getListingAssetsRpc } from "./shared/contracts";

export default function contribute(server: PluginServerContext) {
  server.handle(getListingAssetsRpc, getListingAssets);
  return () => {};
}
