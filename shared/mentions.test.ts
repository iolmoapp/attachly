import assert from "node:assert/strict";
import test from "node:test";
import {
  applyAttachmentTagReplacement,
  buildAttachmentMentionItems,
  filterAttachmentMentionItems,
  findActiveAtMention,
  hasActiveSlashCommand,
} from "./mentions.ts";

test("findActiveAtMention detects @ at start and mid-sentence while ignoring emails", () => {
  assert.deepEqual(findActiveAtMention("@", 1), { start: 0, end: 1, query: "" });
  assert.deepEqual(findActiveAtMention("Compare @rep", 12), { start: 8, end: 12, query: "rep" });
  assert.equal(findActiveAtMention("mail user@example.com", 21), null);
  assert.equal(findActiveAtMention("Compare @report.pdf and more", 28), null);
});

test("hasActiveSlashCommand yields priority to slash commands over @", () => {
  assert.equal(hasActiveSlashCommand("/help", 5), true);
  assert.equal(findActiveAtMention("/cmd", 4), null);
  assert.equal(findActiveAtMention("hello /skill", 12), null);
  assert.deepEqual(findActiveAtMention("/cmd @foo", 9), { start: 5, end: 9, query: "foo" });
});

test("buildAttachmentMentionItems handles mixed attachments, folders, and name collisions", () => {
  const folders = new Set(["/Users/olmopallaroni/.github"]);
  const items = buildAttachmentMentionItems(
    [
      {
        kind: "image",
        metadata: { id: "img-1", mimeType: "image/png", fileName: "shot.png" },
      },
      {
        kind: "image",
        metadata: { id: "img-2", mimeType: "image/png", fileName: "shot.png" },
      },
      {
        kind: "file",
        attachment: { id: "f-1", fileName: "My Report.pdf", mimeType: "application/pdf" },
      },
      {
        kind: "workspace_file",
        path: "src/index.ts",
        selection: { kind: "whole_file" },
      },
      {
        kind: "workspace_file",
        path: "test/index.ts",
        selection: { kind: "whole_file" },
      },
      {
        kind: "workspace_file",
        path: "/Users/olmopallaroni/.github",
        selection: { kind: "whole_file" },
      },
    ],
    folders,
  );

  assert.equal(items.length, 6);
  // Colliding image filenames disambiguate with attachment number.
  assert.equal(items[0]?.insertToken, '@"shot.png (#1)"');
  assert.equal(items[1]?.insertToken, '@"shot.png (#2)"');
  // Filenames with spaces get quoted.
  assert.equal(items[2]?.insertToken, '@"My Report.pdf"');
  // Colliding workspace filenames disambiguate with path.
  assert.equal(items[3]?.insertToken, "@src/index.ts");
  assert.equal(items[4]?.insertToken, "@test/index.ts");
  // Registered folder gets directory icon and Folder badge.
  assert.equal(items[5]?.icon, "directory");
  assert.equal(items[5]?.tag, "Folder");
  assert.equal(items[5]?.insertToken, "@.github");
});

test("filterAttachmentMentionItems orders best match last for above-input popover and highlights matches", () => {
  const items = buildAttachmentMentionItems(
    [
      { kind: "file", attachment: { id: "1", fileName: "budget.csv", mimeType: "text/csv" } },
      { kind: "file", attachment: { id: "2", fileName: "report.pdf", mimeType: "application/pdf" } },
      { kind: "file", attachment: { id: "3", fileName: "pre-report.pdf", mimeType: "application/pdf" } },
    ],
    new Set(),
  );

  const empty = filterAttachmentMentionItems(items, "");
  assert.deepEqual(
    empty.map((o) => o.label),
    ["pre-report.pdf", "report.pdf", "budget.csv"],
  );

  const filtered = filterAttachmentMentionItems(items, "rep");
  // Prefix match "report.pdf" ranks ahead of substring "pre-report.pdf", so it appears last (closest to input).
  assert.deepEqual(
    filtered.map((o) => o.label),
    ["pre-report.pdf", "report.pdf"],
  );
  assert.deepEqual(filtered[1]?.labelMatches, [{ start: 0, end: 3 }]);
  assert.deepEqual(filtered[0]?.labelMatches, [{ start: 4, end: 7 }]);

  // 1-based index lookup works.
  const byIndex = filterAttachmentMentionItems(items, "1");
  assert.deepEqual(
    byIndex.map((o) => o.label),
    ["budget.csv"],
  );
});

test("applyAttachmentTagReplacement inserts tag with single trailing space and accurate cursor", () => {
  const mention = findActiveAtMention("Compare @rep with other", 12)!;
  const result = applyAttachmentTagReplacement({
    text: "Compare @rep with other",
    mention,
    insertToken: "@report.pdf",
  });
  assert.equal(result.text, "Compare @report.pdf with other");
  assert.equal(result.cursor, "Compare @report.pdf ".length);

  const atEnd = findActiveAtMention("Look at @", 9)!;
  const resultEnd = applyAttachmentTagReplacement({
    text: "Look at @",
    mention: atEnd,
    insertToken: '@"My Report.pdf"',
  });
  assert.equal(resultEnd.text, 'Look at @"My Report.pdf" ');
  assert.equal(resultEnd.cursor, resultEnd.text.length);
});
