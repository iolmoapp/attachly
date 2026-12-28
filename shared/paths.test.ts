import assert from "node:assert/strict";
import test from "node:test";
import {
  WORKSPACE_FILE_DRAG_MIME,
  buildAbsoluteFolderPath,
  folderDisplayName,
  parseAssistantFileLinkTarget,
  parseWorkspaceFileDragPayload,
  serializeFolderDragPayload,
  serializeWorkspaceFileDragPayload,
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

test("parseAssistantFileLinkTarget parses file:// links with single line, line ranges, and root workspace", () => {
  const singleLine = parseAssistantFileLinkTarget({
    url: "file:///Users/olmopallaroni/paseo-plugins/attachly/package.json#L4",
    workspaceRoot: "/",
  });
  assert.deepEqual(singleLine, {
    path: "/Users/olmopallaroni/paseo-plugins/attachly/package.json",
    selection: { kind: "line_range", startLine: 4, endLine: 4 },
    isDirectory: false,
  });

  const rangeInProject = parseAssistantFileLinkTarget({
    url: "file:///Users/olmopallaroni/paseo-plugins/attachly/client/controller.tsx#L10-L20",
    workspaceRoot: "/Users/olmopallaroni/paseo-plugins/attachly",
  });
  assert.deepEqual(rangeInProject, {
    path: "client/controller.tsx",
    selection: { kind: "line_range", startLine: 10, endLine: 20 },
    isDirectory: false,
  });

  const outsideProject = parseAssistantFileLinkTarget({
    url: "file:///Users/olmopallaroni/paseo-plugins/forkly/server/forkers.ts#L12",
    workspaceRoot: "/Users/olmopallaroni/paseo-plugins/attachly",
  });
  assert.deepEqual(outsideProject, {
    path: "/Users/olmopallaroni/paseo-plugins/forkly/server/forkers.ts",
    selection: { kind: "line_range", startLine: 12, endLine: 12 },
    isDirectory: false,
  });

  const encodedSpaces = parseAssistantFileLinkTarget({
    url: "file:///Users/olmo/My%20Docs/notes%20v2.md",
    workspaceRoot: "/",
  });
  assert.deepEqual(encodedSpaces, {
    path: "/Users/olmo/My Docs/notes v2.md",
    selection: { kind: "whole_file" },
    isDirectory: false,
  });

  const trailingDir = parseAssistantFileLinkTarget({
    url: "file:///Users/olmo/paseo-plugins/attachly/",
    workspaceRoot: "/",
  });
  assert.deepEqual(trailingDir, {
    path: "/Users/olmo/paseo-plugins/attachly",
    selection: { kind: "whole_file" },
    isDirectory: true,
  });
});

test("parseAssistantFileLinkTarget resolves tooltip-resolved bare filenames, inline line syntax, and ignores web URLs", () => {
  const fromTooltip = parseAssistantFileLinkTarget({
    url: "package.json:4",
    tooltipDestination: "packages/app/package.json:4",
    workspaceRoot: "/Users/olmo/repo",
  });
  assert.deepEqual(fromTooltip, {
    path: "packages/app/package.json",
    selection: { kind: "line_range", startLine: 4, endLine: 4 },
    isDirectory: false,
  });

  const sandbox = parseAssistantFileLinkTarget({
    url: "sandbox:/Users/olmo/repo/src/index.ts#L8-L15",
    workspaceRoot: "/Users/olmo/repo",
  });
  assert.deepEqual(sandbox, {
    path: "src/index.ts",
    selection: { kind: "line_range", startLine: 8, endLine: 15 },
    isDirectory: false,
  });

  assert.equal(
    parseAssistantFileLinkTarget({ url: "https://github.com/iolmoapp/attachly", workspaceRoot: "/" }),
    null,
  );
  assert.equal(
    parseAssistantFileLinkTarget({ url: "mailto:test@example.com", workspaceRoot: "/" }),
    null,
  );
  assert.equal(
    parseAssistantFileLinkTarget({ url: "#section-1", workspaceRoot: "/" }),
    null,
  );

  const payload = JSON.parse(
    serializeWorkspaceFileDragPayload({
      serverId: "srv_1",
      workspaceId: "wks_1",
      path: "/Users/olmo/package.json",
      selection: { kind: "line_range", startLine: 4, endLine: 4 },
    }),
  );
  assert.deepEqual(payload.attachment, {
    kind: "workspace_file",
    path: "/Users/olmo/package.json",
    selection: { kind: "line_range", startLine: 4, endLine: 4 },
  });
});

test("parseWorkspaceFileDragPayload round-trips whole-file and line-range payloads and rejects invalid JSON", () => {
  const wholeRaw = serializeFolderDragPayload({
    serverId: "srv_1",
    workspaceId: "wks_1",
    folderPath: "/Users/olmo/repo/.github",
  });
  assert.deepEqual(parseWorkspaceFileDragPayload(wholeRaw), {
    serverId: "srv_1",
    workspaceId: "wks_1",
    path: "/Users/olmo/repo/.github",
    selection: { kind: "whole_file" },
  });

  const lineRaw = serializeWorkspaceFileDragPayload({
    serverId: "srv_1",
    workspaceId: "wks_1",
    path: "src/index.ts",
    selection: { kind: "line_range", startLine: 10, endLine: 20 },
  });
  assert.deepEqual(parseWorkspaceFileDragPayload(lineRaw), {
    serverId: "srv_1",
    workspaceId: "wks_1",
    path: "src/index.ts",
    selection: { kind: "line_range", startLine: 10, endLine: 20 },
  });

  assert.equal(parseWorkspaceFileDragPayload(""), null);
  assert.equal(parseWorkspaceFileDragPayload("not-json"), null);
  assert.equal(parseWorkspaceFileDragPayload(JSON.stringify({ version: 1 })), null);
});
