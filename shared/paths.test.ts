import assert from "node:assert/strict";
import test from "node:test";
import {
  WORKSPACE_FILE_DRAG_MIME,
  buildAbsoluteFolderPath,
  folderDisplayName,
  serializeFolderDragPayload,
} from "./paths.ts";

test("buildAbsoluteFolderPath resolves relative folder under filesystem root /", () => {
  assert.equal(
    buildAbsoluteFolderPath("/", "Users/olmopallaroni/.github"),
    "/Users/olmopallaroni/.github",
  );
});

test("buildAbsoluteFolderPath resolves relative folder under project root without trailing slash", () => {
  assert.equal(
    buildAbsoluteFolderPath("/Users/olmopallaroni/project/", "src/components/"),
    "/Users/olmopallaroni/project/src/components",
  );
  assert.equal(
    buildAbsoluteFolderPath("/Users/olmopallaroni/project", "."),
    "/Users/olmopallaroni/project",
  );
});

test("buildAbsoluteFolderPath preserves already-absolute and tilde paths", () => {
  assert.equal(buildAbsoluteFolderPath("/tmp", "/var/log/"), "/var/log");
  assert.equal(buildAbsoluteFolderPath("/tmp", "~/docs/"), "~/docs");
  assert.equal(buildAbsoluteFolderPath("C:\\repo", "src\\ui"), "C:\\repo\\src\\ui");
});

test("folderDisplayName handles dotfiles, nested paths, and root", () => {
  assert.equal(folderDisplayName("/Users/olmopallaroni/.github"), ".github");
  assert.equal(folderDisplayName("/Users/olmopallaroni/src/"), "src");
  assert.equal(folderDisplayName("/"), "/");
});

test("serializeFolderDragPayload produces valid Paseo v1 workspace-file drag JSON", () => {
  const serialized = serializeFolderDragPayload({
    serverId: "srv_1",
    workspaceId: "wks_1",
    folderPath: "/Users/olmopallaroni/.github",
  });
  assert.equal(WORKSPACE_FILE_DRAG_MIME, "application/x-paseo-workspace-file+json");
  assert.deepEqual(JSON.parse(serialized), {
    version: 1,
    serverId: "srv_1",
    workspaceId: "wks_1",
    attachment: {
      kind: "workspace_file",
      path: "/Users/olmopallaroni/.github",
      selection: { kind: "whole_file" },
    },
  });
});
