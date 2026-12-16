import assert from "node:assert/strict";
import test from "node:test";
import {
  appendMessageQuoteAttachment,
  applyAttachmentTagReplacement,
  buildAttachmentMentionItems,
  buildComposerPillLookup,
  buildMessageQuoteAttachment,
  buildMessageQuoteTitle,
  buildSentMessagePillLookup,
  computePillArrowTarget,
  computePillBackspaceDeletion,
  computePillForwardDelete,
  filterAttachmentMentionItems,
  findActiveAtMention,
  findPillRanges,
  hasActiveSlashCommand,
  parseMessageQuoteText,
  segmentTextWithPills,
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

test("findPillRanges & segmentTextWithPills render unquoted display labels, tones, and respect boundaries", () => {
  const folders = new Set(["/repo/.github"]);
  const quote = buildMessageQuoteAttachment({
    text: "Backspacing after the pill should delete the whole pill",
    source: "user",
  })!;
  const items = buildAttachmentMentionItems(
    [
      { kind: "file", attachment: { id: "1", fileName: "report.pdf", mimeType: "application/pdf" } },
      {
        kind: "image",
        metadata: { id: "2", mimeType: "image/png", fileName: "Screenshot 2026-12-16 alle 16.59.44.png" },
      },
      { kind: "workspace_file", path: "/repo/.github", selection: { kind: "whole_file" } },
      quote,
    ],
    folders,
  );
  const lookup = buildComposerPillLookup(items);

  const text =
    'Compare @report.pdf & @"Screenshot 2026-12-16 alle 16.59.44.png" in @.github. Also check ' +
    quote.attachment.title.replace(/^/, '@"').replace(/$/, '"') +
    " and user@report.pdf";
  const segments = segmentTextWithPills(text, lookup);
  const pills = segments.filter((s) => s.kind === "pill");

  assert.equal(pills.length, 4);
  assert.deepEqual(
    pills.map((p) => ({ displayLabel: p.displayLabel, tone: p.tone })),
    [
      { displayLabel: "@report.pdf", tone: "file" },
      { displayLabel: "@Screenshot 2026-12-16 alle 16.59.44.png", tone: "file" },
      { displayLabel: "@.github", tone: "directory" },
      { displayLabel: `@${quote.attachment.title}`, tone: "quote" },
    ],
  );

  // Active mention being typed at cursor is excluded from pillification.
  const active = findActiveAtMention("See @report.pdf", 15);
  assert.equal(findPillRanges("See @report.pdf", lookup, { activeMention: active }).length, 0);
});

test("computePillBackspaceDeletion, forward delete, and arrow skipping treat pills atomically", () => {
  const items = buildAttachmentMentionItems(
    [
      { kind: "file", attachment: { id: "1", fileName: "report.pdf", mimeType: "application/pdf" } },
      {
        kind: "image",
        metadata: { id: "2", mimeType: "image/png", fileName: "Screenshot 2026.png" },
      },
    ],
    new Set(),
  );
  const lookup = buildComposerPillLookup(items);

  // 1. Flush immediately after pill deletes the entire pill.
  const text1 = 'Check @"Screenshot 2026.png" next';
  const pills1 = findPillRanges(text1, lookup);
  const flushEnd = pills1[0]!.end;
  assert.deepEqual(
    computePillBackspaceDeletion({ text: text1, cursor: flushEnd, pills: pills1 }),
    { text: "Check  next", cursor: 6 },
  );

  // 2. Immediately after auto-inserted trailing space deletes pill + space in one keypress.
  assert.deepEqual(
    computePillBackspaceDeletion({
      text: text1,
      cursor: flushEnd + 1,
      pills: pills1,
      justInsertedEnd: flushEnd + 1,
    }),
    { text: "Check next", cursor: 6 },
  );

  // 3. Trailing space before another word (not just inserted) lets Backspace remove space first.
  assert.equal(
    computePillBackspaceDeletion({ text: text1, cursor: flushEnd + 1, pills: pills1 }),
    null,
  );

  // 4. Trailing space at end of input deletes whole pill + trailing space in one keypress.
  const textEnd = "Check @report.pdf ";
  const pillsEnd = findPillRanges(textEnd, lookup);
  assert.deepEqual(
    computePillBackspaceDeletion({ text: textEnd, cursor: textEnd.length, pills: pillsEnd }),
    { text: "Check ", cursor: 6 },
  );

  // 5. Forward delete at start of pill removes the entire pill.
  assert.deepEqual(
    computePillForwardDelete({ text: text1, cursor: pills1[0]!.start, pills: pills1 }),
    { text: "Check  next", cursor: 6 },
  );

  // 6. ArrowLeft from end jumps to start; ArrowRight from start jumps to end.
  assert.equal(
    computePillArrowTarget({ cursor: pills1[0]!.end, direction: "left", pills: pills1 }),
    pills1[0]!.start,
  );
  assert.equal(
    computePillArrowTarget({ cursor: pills1[0]!.start, direction: "right", pills: pills1 }),
    pills1[0]!.end,
  );
});

test("message quote attachment helpers build, parse, deduplicate, and match sent-message pills", () => {
  const title = buildMessageQuoteTitle('  First   line\nwith "quotes" and a longer explanation for truncation  ');
  assert.ok(title.length <= 36);
  assert.ok(!title.includes('"'));
  assert.ok(title.endsWith("…"));

  const att = buildMessageQuoteAttachment({
    text: "Use exponential backoff with jitter for retries.",
    source: "assistant",
  })!;
  assert.equal(att.kind, "agent_attachment");
  assert.equal(att.attachment.type, "text");
  assert.equal(att.attachment.mimeType, "text/plain");
  assert.deepEqual(parseMessageQuoteText(att.attachment.text), {
    source: "assistant",
    body: "Use exponential backoff with jitter for retries.",
  });

  // Deduplication prevents adding the same quote twice.
  const once = appendMessageQuoteAttachment([], att);
  const twice = appendMessageQuoteAttachment(once, att);
  assert.equal(once.length, 1);
  assert.equal(twice.length, 1);

  // Sent message lookup resolves image, folder, quote tones, and falls back for quoted @ mentions.
  const sentLookup = buildSentMessagePillLookup(
    [{ id: "img1", fileName: "shot 1.png" }],
    [
      { type: "text", mimeType: "text/plain", title: ".github", text: "Workspace file: /repo/.github" },
      att.attachment,
    ],
    new Set(["/repo/.github"]),
  );
  const sentText = `See @"shot 1.png", @.github, @"${att.attachment.title}", and @"fallback image.png"`;
  const sentPills = findPillRanges(sentText, sentLookup, { fallbackQuotedMentions: true });
  assert.deepEqual(
    sentPills.map((p) => ({ display: p.displayLabel, tone: p.tone })),
    [
      { display: "@shot 1.png", tone: "file" },
      { display: "@.github", tone: "directory" },
      { display: `@${att.attachment.title}`, tone: "quote" },
      { display: "@fallback image.png", tone: "file" },
    ],
  );
});
