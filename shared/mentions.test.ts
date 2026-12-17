import assert from "node:assert/strict";
import test from "node:test";
import {
  appendMessageQuoteAttachment,
  applyAttachmentRemovalToText,
  applyAttachmentTagReplacement,
  buildAttachmentMentionItems,
  buildComposerPillLookup,
  buildMessageQuoteAttachment,
  buildMessageQuoteTitle,
  buildSentMessagePillLookup,
  computePillArrowTarget,
  computePillBackspaceDeletion,
  computePillForwardDelete,
  diffAttachmentMentions,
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

test("diffAttachmentMentions & applyAttachmentRemovalToText remove all tag pills for a deleted attachment", () => {
  const img = {
    kind: "image",
    metadata: { id: "img-1", mimeType: "image/png", fileName: "image.png" },
  };
  const shot = {
    kind: "image",
    metadata: { id: "img-2", mimeType: "image/png", fileName: "Screenshot 2026-12-16 alle 15.30.12.png" },
  };
  const folder = {
    kind: "workspace_file",
    path: "/repo/.github",
    selection: { kind: "whole_file" },
  };
  const quote = buildMessageQuoteAttachment({
    text: "Keep retries bounded with jitter",
    source: "assistant",
  })!;
  const folders = new Set(["/repo/.github"]);

  const prevAttachments = [img, shot, folder, quote];
  const prevItems = buildAttachmentMentionItems(prevAttachments, folders);

  // 1. Removing an image strips all occurrences (start, middle, end, before punctuation) while preserving other pills.
  const nextAfterImg = [shot, folder, quote];
  const nextItemsAfterImg = buildAttachmentMentionItems(nextAfterImg, folders);
  const diffImg = diffAttachmentMentions({
    prevAttachments,
    prevItems,
    nextAttachments: nextAfterImg,
    nextItems: nextItemsAfterImg,
  });
  assert.deepEqual(Array.from(diffImg.removedTokens), ["@image.png"]);
  assert.equal(diffImg.renamedTokens.size, 0);

  const midText =
    '@image.png compare @image.png and @"Screenshot 2026-12-16 alle 15.30.12.png" with @image.png, plus @image.png';
  const res1 = applyAttachmentRemovalToText({
    text: midText,
    selection: { start: midText.length, end: midText.length },
    prevItems,
    removedTokens: diffImg.removedTokens,
    renamedTokens: diffImg.renamedTokens,
  });
  assert.equal(res1.changed, true);
  assert.equal(
    res1.text,
    'compare and @"Screenshot 2026-12-16 alle 15.30.12.png" with, plus',
  );
  assert.deepEqual(res1.selection, { start: res1.text.length, end: res1.text.length });

  // 2. Removing the only tagged attachment clears pill + auto-inserted trailing space completely.
  const onlyPrev = [shot];
  const onlyPrevItems = buildAttachmentMentionItems(onlyPrev, folders);
  const diffOnly = diffAttachmentMentions({
    prevAttachments: onlyPrev,
    prevItems: onlyPrevItems,
    nextAttachments: [],
    nextItems: [],
  });
  const resOnly = applyAttachmentRemovalToText({
    text: '@"Screenshot 2026-12-16 alle 15.30.12.png" @"Screenshot 2026-12-16 alle 15.30.12.png" ',
    prevItems: onlyPrevItems,
    removedTokens: diffOnly.removedTokens,
    renamedTokens: diffOnly.renamedTokens,
  });
  assert.equal(resOnly.text, "");
  assert.deepEqual(resOnly.selection, { start: 0, end: 0 });

  // 3. Consecutive pills before end of text or punctuation collapse cleanly with accurate cursor mapping.
  const tripleText = "See @image.png @image.png @image.png.";
  const resTriple = applyAttachmentRemovalToText({
    text: tripleText,
    selection: { start: tripleText.length, end: tripleText.length },
    prevItems,
    removedTokens: diffImg.removedTokens,
    renamedTokens: diffImg.renamedTokens,
  });
  assert.equal(resTriple.text, "See.");
  assert.deepEqual(resTriple.selection, { start: 4, end: 4 });

  // 4. Removing a quoted attachment & folder leaves newlines and unrelated email addresses intact.
  const nextAfterFolderQuote = [img, shot];
  const nextItemsAfterFQ = buildAttachmentMentionItems(nextAfterFolderQuote, folders);
  const diffFQ = diffAttachmentMentions({
    prevAttachments,
    prevItems,
    nextAttachments: nextAfterFolderQuote,
    nextItems: nextItemsAfterFQ,
  });
  const multiLine = `Line 1\n@.github\nCheck @"${quote.attachment.title}" and foo@.github`;
  const resFQ = applyAttachmentRemovalToText({
    text: multiLine,
    prevItems,
    removedTokens: diffFQ.removedTokens,
    renamedTokens: diffFQ.renamedTokens,
  });
  assert.equal(resFQ.text, "Line 1\n\nCheck and foo@.github");
});

test("deleting a colliding duplicate removes its pill and re-indexes surviving pills in one pass", () => {
  const s1 = { kind: "image", metadata: { id: "s1", mimeType: "image/png", fileName: "shot.png" } };
  const s2 = { kind: "image", metadata: { id: "s2", mimeType: "image/png", fileName: "shot.png" } };
  const s3 = { kind: "image", metadata: { id: "s3", mimeType: "image/png", fileName: "shot.png" } };

  // Three colliding images: deleting #2 removes @"shot.png (#2)" and shifts #3 -> #2 without deleting it.
  const prev3 = [s1, s2, s3];
  const prevItems3 = buildAttachmentMentionItems(prev3, new Set());
  const next2 = [s1, s3];
  const nextItems2 = buildAttachmentMentionItems(next2, new Set());
  const diff3to2 = diffAttachmentMentions({
    prevAttachments: prev3,
    prevItems: prevItems3,
    nextAttachments: next2,
    nextItems: nextItems2,
  });

  const res3to2 = applyAttachmentRemovalToText({
    text: 'Compare @"shot.png (#1)", @"shot.png (#2)", and @"shot.png (#3)"',
    prevItems: prevItems3,
    removedTokens: diff3to2.removedTokens,
    renamedTokens: diff3to2.renamedTokens,
  });
  assert.equal(res3to2.text, 'Compare @"shot.png (#1)",, and @"shot.png (#2)"');

  // Two colliding images: deleting #1 removes @"shot.png (#1)" and collapses #2 back to @shot.png.
  const next1 = [s3];
  const nextItems1 = buildAttachmentMentionItems(next1, new Set());
  const diff2to1 = diffAttachmentMentions({
    prevAttachments: next2,
    prevItems: nextItems2,
    nextAttachments: next1,
    nextItems: nextItems1,
  });
  const res2to1 = applyAttachmentRemovalToText({
    text: 'Use @"shot.png (#1)" vs @"shot.png (#2)"',
    prevItems: nextItems2,
    removedTokens: diff2to1.removedTokens,
    renamedTokens: diff2to1.renamedTokens,
  });
  assert.equal(res2to1.text, "Use vs @shot.png");
});
