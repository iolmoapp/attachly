import assert from "node:assert/strict";
import test from "node:test";
import {
  appendMessageQuoteAttachment,
  appendPaseoTabAttachment,
  appendPathReferenceAttachment,
  applyAttachmentRemovalToText,
  applyAttachmentTagReplacement,
  buildAttachmentMentionItems,
  buildComposerPillLookup,
  buildMessageQuoteAttachment,
  buildMessageQuoteTitle,
  buildPaseoTabAttachment,
  buildPathReferenceAttachment,
  buildSentMessagePillLookup,
  collectComposerPadPositions,
  computeAndroidExtendedPaddingTop,
  computeNativeComposerDisplayBackspace,
  computeNativePillBackspaceEdit,
  computeNativePillBoxFrames,
  computeNativePillRowMetrics,
  computeNativeVerticalScale,
  computePillArrowTarget,
  computePillBackspaceDeletion,
  computePillForwardDelete,
  computeQuotePopoverTop,
  createInitialAndroidFontScaleCalibration,
  detectThemeModeFromForeground,
  diffAttachmentMentions,
  extractPromptTextAttachments,
  filterAttachmentMentionItems,
  findActiveAtMention,
  findPillRanges,
  formatComposerPillDisplay,
  hasActiveSlashCommand,
  inferPostEditCursor,
  isMacAppBundlePath,
  mapCanonicalOffsetToDisplay,
  mapDisplayOffsetToCanonical,
  mapPillsToMeasuredLines,
  nextMessageQuoteNumber,
  parseColorRgb,
  parseMessageQuoteText,
  parsePaseoTabReferenceText,
  parsePathReferenceText,
  parsePromptTextAttachmentSuffix,
  parseSidebarlyDragKey,
  parseWorkspaceTabTestId,
  resolveEditingActiveMention,
  segmentTextWithPills,
  snapNativeComposerSelection,
  splitFlattenedPromptAttachments,
  stepAndroidFontScaleCalibration,
  stripComposerPillPadSpaces,
  stripNativePillSpaces,
  stripQuotesFromKnownPills,
} from "./mentions.ts";
import { attachlySettings } from "./settings.ts";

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

test("filterAttachmentMentionItems lists #1 at top down to newest at bottom and keeps best query match last", () => {
  const items = buildAttachmentMentionItems(
    [
      { kind: "file", attachment: { id: "1", fileName: "budget.csv", mimeType: "text/csv" } },
      { kind: "file", attachment: { id: "2", fileName: "report.pdf", mimeType: "application/pdf" } },
      { kind: "file", attachment: { id: "3", fileName: "pre-report.pdf", mimeType: "application/pdf" } },
    ],
    new Set(),
  );

  // Empty query lists #1 -> #2 -> #3 top-to-bottom so the newest attachment sits closest to the composer.
  const empty = filterAttachmentMentionItems(items, "");
  assert.deepEqual(
    empty.map((o) => o.label),
    ["budget.csv", "report.pdf", "pre-report.pdf"],
  );

  const filtered = filterAttachmentMentionItems(items, "rep");
  // Prefix match "report.pdf" still ranks ahead of substring "pre-report.pdf", so it appears last (closest to input).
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

test("findPillRanges & segmentTextWithPills render concise quote refs, tones, and keep pills intact when typing before @", () => {
  const folders = new Set(["/repo/.github"]);
  const quote = buildMessageQuoteAttachment({
    text: "Backspacing after the pill should delete the whole pill",
    source: "user",
    quoteNumber: 1,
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

  // Quotes use compact @quote-1 reference tokens instead of repeating quoted text.
  assert.equal(items[3]?.insertToken, "@quote-1");

  const text =
    'Compare @report.pdf & s@"Screenshot 2026-12-16 alle 16.59.44.png" in @.github. Also check @quote-1 and user@example.com';
  const segments = segmentTextWithPills(text, lookup);
  const pills = segments.filter((s) => s.kind === "pill");

  assert.equal(pills.length, 4);
  assert.deepEqual(
    pills.map((p) => ({ displayLabel: p.displayLabel, tone: p.tone })),
    [
      { displayLabel: "@report.pdf", tone: "file" },
      { displayLabel: "@Screenshot 2026-12-16 alle 16.59.44.png", tone: "file" },
      { displayLabel: "@.github", tone: "directory" },
      { displayLabel: "@quote-1", tone: "quote" },
    ],
  );
  assert.ok(pills[3]?.tooltip?.includes("User quote:"));

  // Typing immediately before an unquoted pill or typing `@` right before an existing pill keeps it intact.
  const adjacentTyped = findPillRanges("ing s@quote-1", lookup);
  assert.equal(adjacentTyped.length, 1);
  assert.equal(adjacentTyped[0]?.displayLabel, "@quote-1");

  const activeBeforePill = findActiveAtMention('ing @@"Screenshot 2026-12-16 alle 16.59.44.png"', 5);
  assert.deepEqual(activeBeforePill, { start: 4, end: 5, query: "" });
  const pillsWithLeadingAt = findPillRanges(
    'ing @@"Screenshot 2026-12-16 alle 16.59.44.png"',
    lookup,
    { activeMention: activeBeforePill },
  );
  assert.equal(pillsWithLeadingAt.length, 1);
  assert.equal(pillsWithLeadingAt[0]?.displayLabel, "@Screenshot 2026-12-16 alle 16.59.44.png");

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

  // 3. Trailing space before another word (even without justInsertedEnd) deletes whole pill + space in one keypress.
  assert.deepEqual(
    computePillBackspaceDeletion({ text: text1, cursor: flushEnd + 1, pills: pills1 }),
    { text: "Check next", cursor: 6 },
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

test("message quote attachment helpers build concise numbered refs, deduplicate, parse multi-paragraph suffixes, and match sent-message pills", () => {
  const title = buildMessageQuoteTitle('  First   line\nwith "quotes" and a longer explanation for truncation  ');
  assert.ok(title.length <= 28);
  assert.ok(!title.includes('"'));
  assert.ok(title.endsWith("…"));

  const att1 = buildMessageQuoteAttachment({
    text: "Use exponential backoff with jitter for retries.",
    source: "assistant",
    quoteNumber: nextMessageQuoteNumber([]),
  })!;
  assert.equal(att1.kind, "agent_attachment");
  assert.equal(att1.attachment.type, "text");
  assert.equal(att1.attachment.mimeType, "text/plain");
  assert.ok(att1.attachment.title.startsWith("Quote #1 · "));
  assert.deepEqual(parseMessageQuoteText(att1.attachment.text), {
    source: "assistant",
    body: "Use exponential backoff with jitter for retries.",
    quoteRef: "quote-1",
  });

  // Deduplication prevents adding the same quote twice even if a new quote number is proposed.
  const once = appendMessageQuoteAttachment([], att1);
  const dupAttempt = buildMessageQuoteAttachment({
    text: "Use exponential backoff with jitter for retries.",
    source: "assistant",
    quoteNumber: nextMessageQuoteNumber(once),
  })!;
  const twice = appendMessageQuoteAttachment(once, dupAttempt);
  assert.equal(once.length, 1);
  assert.equal(twice.length, 1);

  // Adding a second distinct quote increments cleanly to @quote-2.
  const att2 = buildMessageQuoteAttachment({
    text: "Cap each batch at 4 concurrent uploads.",
    source: "user",
    quoteNumber: nextMessageQuoteNumber(once),
  })!;
  const both = appendMessageQuoteAttachment(once, att2);
  assert.equal(both.length, 2);
  assert.equal(parseMessageQuoteText(att2.attachment.text)?.quoteRef, "quote-2");

  // Legacy quotes without (@quote-N) still parse cleanly.
  assert.deepEqual(parseMessageQuoteText("Quoted from assistant message:\nHi! I'm ready to help."), {
    source: "assistant",
    body: "Hi! I'm ready to help.",
    quoteRef: null,
  });

  // Sent message lookup resolves image, folder, concise @quote-1/@quote-2, and legacy quote pills.
  const sentLookup = buildSentMessagePillLookup(
    [{ id: "img1", fileName: "shot 1.png" }],
    [
      { type: "text", mimeType: "text/plain", title: ".github", text: "Workspace file: /repo/.github" },
      att1.attachment,
      att2.attachment,
    ],
    new Set(["/repo/.github"]),
  );
  const sentText = `See @"shot 1.png", @.github, @quote-1, @quote-2, and @"fallback image.png"`;
  const sentPills = findPillRanges(sentText, sentLookup, { fallbackQuotedMentions: true });
  assert.deepEqual(
    sentPills.map((p) => ({ display: p.displayLabel, tone: p.tone })),
    [
      { display: "@shot 1.png", tone: "file" },
      { display: "@.github", tone: "directory" },
      { display: "@quote-1", tone: "quote" },
      { display: "@quote-2", tone: "quote" },
      { display: "@fallback image.png", tone: "file" },
    ],
  );

  // Prompt attachment extraction preserves multi-paragraph quotes and workspace folder blocks.
  const providerPrompt =
    "Fix @quote-1\n\n" +
    "Quoted from assistant message (@quote-1):\nParagraph one\n\nParagraph two\n\n" +
    "Workspace file: /tmp/opencode";
  const extracted = extractPromptTextAttachments("Fix @quote-1", providerPrompt);
  assert.equal(extracted.length, 2);
  assert.equal(parseMessageQuoteText(extracted[0]!.text)?.body, "Paragraph one\n\nParagraph two");
  assert.equal(extracted[1]!.title, "opencode");
  assert.equal(extracted[1]!.text, "Workspace file: /tmp/opencode");

  // Flattened message splitting recovers clean text and attachments from legacy forked rows.
  const split = splitFlattenedPromptAttachments(
    'test @"Hi! I\'m ready to help."\n\nQuoted from assistant message:\nHi! I\'m ready to help.',
  );
  assert.ok(split);
  assert.equal(split.cleanText, 'test @"Hi! I\'m ready to help."');
  assert.equal(split.attachments.length, 1);
  assert.equal(parsePromptTextAttachmentSuffix("Workspace file: /tmp/opencode").length, 1);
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
  const multiLine = "Line 1\n@.github\nCheck @quote-1 and foo@example.com";
  const resFQ = applyAttachmentRemovalToText({
    text: multiLine,
    prevItems,
    removedTokens: diffFQ.removedTokens,
    renamedTokens: diffFQ.renamedTokens,
  });
  assert.equal(resFQ.text, "Line 1\n\nCheck and foo@example.com");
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

test("dragged single-line and line-range workspace files tag consistently and survive harness-switch handoff prompts", () => {
  const singleLineAtt = {
    kind: "workspace_file",
    path: "/Users/olmopallaroni/paseo-plugins/attachly/package.json",
    selection: { kind: "line_range", startLine: 4, endLine: 4 },
  };
  const rangeAtt = {
    kind: "workspace_file",
    path: "client/controller.tsx",
    selection: { kind: "line_range", startLine: 10, endLine: 20 },
  };
  const items = buildAttachmentMentionItems([singleLineAtt, rangeAtt], new Set());
  assert.equal(items[0]!.label, "package.json:4");
  assert.equal(items[0]!.insertToken, "@package.json:4");
  assert.equal(items[1]!.label, "controller.tsx:10-20");
  assert.equal(items[1]!.insertToken, "@controller.tsx:10-20");

  // Harness change prepends <chat-history-summary> ahead of the first post-switch message in providerPromptText.
  const postSwitchPrompt =
    "<chat-history-summary>\nChat history from this Paseo conversation before switching from antigravity to pi.\n\n[User] hi\n[Assistant] ready\n</chat-history-summary>\n\n" +
    "Check @package.json:4 and @controller.tsx:10-20\n\n" +
    "Workspace file: /Users/olmopallaroni/paseo-plugins/attachly/package.json\nLines: 4-4\n\n" +
    "Workspace file: client/controller.tsx\nLines: 10-20";

  const recovered = extractPromptTextAttachments(
    "Check @package.json:4 and @controller.tsx:10-20",
    postSwitchPrompt,
  );
  assert.equal(recovered.length, 2);
  assert.equal(recovered[0]!.title, "package.json");
  assert.equal(
    recovered[0]!.text,
    "Workspace file: /Users/olmopallaroni/paseo-plugins/attachly/package.json\nLines: 4-4",
  );
  assert.equal(recovered[1]!.title, "controller.tsx");
  assert.equal(recovered[1]!.text, "Workspace file: client/controller.tsx\nLines: 10-20");

  // Sent-message pill lookup matches both concise @package.json:4 and legacy @package.json:4-4.
  const sentLookup = buildSentMessagePillLookup([], recovered, new Set());
  const segs = segmentTextWithPills("Check @package.json:4 and @controller.tsx:10-20", sentLookup);
  const pills = segs.filter((s) => s.kind === "pill");
  assert.equal(pills.length, 2);
  assert.equal(pills[0]!.displayLabel, "@package.json:4");
  assert.equal(pills[1]!.displayLabel, "@controller.tsx:10-20");

  const legacySegs = segmentTextWithPills("Check @package.json:4-4", sentLookup);
  assert.equal(legacySegs.filter((s) => s.kind === "pill").length, 1);

  // Flattened post-switch prompt also splits cleanly without leaking <chat-history-summary>.
  const split = splitFlattenedPromptAttachments(postSwitchPrompt);
  assert.ok(split);
  assert.equal(split.cleanText, "Check @package.json:4 and @controller.tsx:10-20");
  assert.equal(split.attachments.length, 2);
});

test("macOS app bundles and unsupported OS items attach as lightweight path references", () => {
  assert.equal(isMacAppBundlePath("/Applications/Safari.app"), true);
  assert.equal(isMacAppBundlePath("/Applications/Xcode.app/"), true);
  assert.equal(isMacAppBundlePath("/Users/me/project.xcodeproj"), true);
  assert.equal(isMacAppBundlePath("/Users/me/notes.txt"), false);

  const appAtt = buildPathReferenceAttachment({
    path: "/Applications/Paseo.app",
    kind: "app",
  });
  assert.ok(appAtt);
  assert.equal(appAtt.attachment.title, "Paseo.app");
  assert.equal(appAtt.attachment.text, "Path reference (app): /Applications/Paseo.app");
  assert.deepEqual(parsePathReferenceText(appAtt.attachment.text), {
    kind: "app",
    path: "/Applications/Paseo.app",
  });

  // Deduplicates identical path references.
  const list1 = appendPathReferenceAttachment([], appAtt);
  const list2 = appendPathReferenceAttachment(list1, appAtt);
  assert.equal(list2.length, 1);

  // Generates clean @ mention item & survives prompt suffix recovery.
  const items = buildAttachmentMentionItems(list2, new Set());
  assert.equal(items.length, 1);
  assert.equal(items[0]!.label, "Paseo.app");
  assert.equal(items[0]!.tag, "App");
  assert.equal(items[0]!.insertToken, "@Paseo.app");

  const recovered = extractPromptTextAttachments(
    "Inspect @Paseo.app",
    "Inspect @Paseo.app\n\nPath reference (app): /Applications/Paseo.app",
  );
  assert.equal(recovered.length, 1);
  assert.equal(recovered[0]!.title, "Paseo.app");
  assert.equal(recovered[0]!.text, "Path reference (app): /Applications/Paseo.app");
});

test("Paseo topbar and sidebar tabs parse and attach as agent/terminal/browser references", () => {
  assert.deepEqual(parseWorkspaceTabTestId("workspace-tab-agent_ag-123", "Fix build"), {
    kind: "agent",
    id: "ag-123",
    title: "Fix build",
  });
  assert.deepEqual(parseWorkspaceTabTestId("workspace-tab-terminal_term-9", "zsh"), {
    kind: "terminal",
    id: "term-9",
    title: "zsh",
  });
  assert.deepEqual(parseWorkspaceTabTestId("workspace-tab-browser_br-42", "Docs"), {
    kind: "browser",
    id: "br-42",
    title: "Docs",
  });
  assert.deepEqual(
    parseWorkspaceTabTestId("workspace-tab-provider_subagent_6_parent_3_sub", "Worker"),
    {
      kind: "agent",
      id: "sub",
      parentAgentId: "parent",
      title: "Worker",
    },
  );
  assert.deepEqual(parseWorkspaceTabTestId("workspace-tab-file_src/index.ts", "index.ts"), {
    kind: "file",
    id: "src/index.ts",
    title: "index.ts",
  });
  assert.equal(parseWorkspaceTabTestId("workspace-tab-modified-agent_ag-123"), null);

  assert.deepEqual(parseSidebarlyDragKey("agent:ag-123", "Chat"), {
    kind: "agent",
    id: "ag-123",
    title: "Chat",
  });
  assert.deepEqual(parseSidebarlyDragKey("terminal:term-7"), {
    kind: "terminal",
    id: "term-7",
  });
  assert.deepEqual(parseSidebarlyDragKey("browser:br-1"), {
    kind: "browser",
    id: "br-1",
  });

  const agentAtt = buildPaseoTabAttachment({
    kind: "agent",
    id: "ag-123",
    title: "Fix build",
  });
  const termAtt = buildPaseoTabAttachment({
    kind: "terminal",
    id: "term-9",
    title: "zsh",
  });
  const browserAtt = buildPaseoTabAttachment({
    kind: "browser",
    id: "br-42",
    title: "localhost:3000",
  });
  assert.ok(agentAtt && termAtt && browserAtt);
  assert.deepEqual(parsePaseoTabReferenceText(agentAtt.attachment.text), {
    kind: "agent",
    id: "ag-123",
    title: "Fix build",
  });
  assert.deepEqual(parsePaseoTabReferenceText(termAtt.attachment.text), {
    kind: "terminal",
    id: "term-9",
    title: "zsh",
  });
  assert.deepEqual(parsePaseoTabReferenceText(browserAtt.attachment.text), {
    kind: "browser",
    id: "br-42",
    title: "localhost:3000",
  });

  // Deduplicates by (kind, id).
  const attached = appendPaseoTabAttachment(
    appendPaseoTabAttachment(appendPaseoTabAttachment([], agentAtt), agentAtt),
    browserAtt,
  );
  assert.equal(attached.length, 2);

  // Recovers both path references and Paseo tab references together after reload/fork.
  const suffix = `${agentAtt.attachment.text}\n\n${browserAtt.attachment.text}\n\nPath reference (app): /Applications/Safari.app`;
  const parsedSuffix = parsePromptTextAttachmentSuffix(suffix);
  assert.equal(parsedSuffix.length, 3);
  assert.equal(parsedSuffix[0]!.title, "Agent · Fix build");
  assert.equal(parsedSuffix[1]!.title, "Browser · localhost:3000");
  assert.equal(parsedSuffix[2]!.title, "Safari.app");
});

test("computeNativePillBackspaceEdit deletes whole pills atomically from mobile text diffs", () => {
  const img = {
    kind: "image",
    metadata: { id: "m1", mimeType: "image/jpeg", fileName: "1000063018.jpg" },
  };
  const spaced = {
    kind: "image",
    metadata: { id: "m2", mimeType: "image/png", fileName: "My Shot 1.png" },
  };
  const items = buildAttachmentMentionItems([img, spaced], new Set());
  const lookup = buildComposerPillLookup(items);

  // 1. Backspace at end of pill removes the entire pill.
  const prev1 = "Check @1000063018.jpg happens";
  const pills1 = findPillRanges(prev1, lookup);
  assert.deepEqual(
    computeNativePillBackspaceEdit({
      prevText: prev1,
      nextText: "Check @1000063018.jp happens",
      prevPills: pills1,
    }),
    { text: "Check  happens", cursor: 6 },
  );

  // 2. Backspace immediately after auto-inserted trailing space removes pill + space.
  const prev2 = "Check @1000063018.jpg ";
  const pills2 = findPillRanges(prev2, lookup);
  assert.deepEqual(
    computeNativePillBackspaceEdit({
      prevText: prev2,
      nextText: "Check @1000063018.jpg",
      prevPills: pills2,
      justInsertedEnd: prev2.length,
    }),
    { text: "Check ", cursor: 6 },
  );

  // 3. Backspace on trailing space later (even without justInsertedEnd) deletes whole pill + space atomically.
  assert.deepEqual(
    computeNativePillBackspaceEdit({
      prevText: prev2,
      nextText: "Check @1000063018.jpg",
      prevPills: pills2,
      justInsertedEnd: null,
    }),
    { text: "Check ", cursor: 6 },
  );

  // 4. Backspace inside a quoted pill removes the entire quoted token cleanly.
  const prev3 = 'Look at @"My Shot 1.png" ok';
  const pills3 = findPillRanges(prev3, lookup);
  assert.deepEqual(
    computeNativePillBackspaceEdit({
      prevText: prev3,
      nextText: 'Look at @"My Shot 1.png ok',
      prevPills: pills3,
    }),
    { text: "Look at  ok", cursor: 8 },
  );

  // 5. Typing, multi-char deletion, or backspacing outside pills returns null.
  assert.equal(
    computeNativePillBackspaceEdit({
      prevText: prev1,
      nextText: `${prev1}!`,
      prevPills: pills1,
    }),
    null,
  );
  assert.equal(
    computeNativePillBackspaceEdit({
      prevText: prev1,
      nextText: "Check @1000063018.jpg happen",
      prevPills: pills1,
    }),
    null,
  );
});

test("parseColorRgb and detectThemeModeFromForeground detect dark/light mobile themes accurately", () => {
  assert.deepEqual(parseColorRgb("#f4f4f5"), [244, 244, 245]);
  assert.deepEqual(parseColorRgb("#fff"), [255, 255, 255]);
  assert.deepEqual(parseColorRgb("#18181bff"), [24, 24, 27]);
  assert.deepEqual(parseColorRgb("rgba(24, 24, 27, 0.9)"), [24, 24, 27]);
  assert.deepEqual(parseColorRgb("rgb(203 213 225 / 1)"), [203, 213, 225]);
  assert.equal(parseColorRgb("not-a-color"), null);

  assert.equal(detectThemeModeFromForeground("#f4f4f5"), "dark");
  assert.equal(detectThemeModeFromForeground("#ffffff"), "dark");
  assert.equal(detectThemeModeFromForeground("#111111"), "light");
  assert.equal(detectThemeModeFromForeground("#4c4f69"), "light");
  assert.equal(detectThemeModeFromForeground(undefined), null);
});

test("computeAndroidExtendedPaddingTop matches PasteInputEditText centering and bottom-anchoring", () => {
  // Single line inside 30dp minimum height: centers vertically -> (30 - 19.2) / 2 = 5.4.
  assert.ok(
    Math.abs(
      computeAndroidExtendedPaddingTop({
        inputHeight: 30,
        paddingTop: 0,
        paddingBottom: 0,
        intrinsicMin: 30,
        contentHeight: 19.2,
        firstLineHeight: 19.2,
        lineCount: 1,
      }) - 5.4,
    ) < 0.01,
  );

  // Single line inside stale tall 50dp bounds: centers inside 30dp + bottom-anchors by (50 - 30) = 25.4.
  assert.ok(
    Math.abs(
      computeAndroidExtendedPaddingTop({
        inputHeight: 50,
        paddingTop: 0,
        paddingBottom: 0,
        intrinsicMin: 30,
        contentHeight: 19.2,
        firstLineHeight: 19.2,
        lineCount: 1,
      }) - 25.4,
    ) < 0.01,
  );

  // Multi-line content taller than intrinsicMin filling viewport: zero extra offset.
  assert.equal(
    computeAndroidExtendedPaddingTop({
      inputHeight: 77,
      paddingTop: 0,
      paddingBottom: 0,
      intrinsicMin: 30,
      contentHeight: 77,
      firstLineHeight: 19.2,
      lineCount: 4,
    }),
    0,
  );

  // Fullscreen mode (intrinsicMin = 0): zero extra offset.
  assert.equal(
    computeAndroidExtendedPaddingTop({
      inputHeight: 300,
      paddingTop: 0,
      paddingBottom: 0,
      intrinsicMin: 0,
      contentHeight: 19.2,
      firstLineHeight: 19.2,
      lineCount: 1,
    }),
    0,
  );
});

test("mapPillsToMeasuredLines aligns pills across wrapped, blank, multi-pill, zero-width-space, and live-typing lines", () => {
  // 1. Single line with trailing zero-width space from measurement Text.
  const singleText = "@quote-1 jehdis";
  const singleRows = mapPillsToMeasuredLines(
    singleText,
    [{ start: 0, end: 8 }],
    [{ text: "@quote-1 jehdis\u200B", x: 0, y: 0, width: 120, height: 20 }],
  );
  assert.equal(singleRows.length, 1);
  assert.deepEqual(singleRows[0]?.segments, [{ kind: "pill", text: "@quote-1", key: "l0-p0" }]);

  // 2. Wrapped Android lines where StaticLayout strips `\n` and soft-wrap spaces, plus blank line & two pills on one line.
  const multiText = "First line\n\nCheck @a.ts and @b.ts here\nwrapped @c.ts";
  const aStart = multiText.indexOf("@a.ts");
  const bStart = multiText.indexOf("@b.ts");
  const cStart = multiText.indexOf("@c.ts");
  const multiRows = mapPillsToMeasuredLines(
    multiText,
    [
      { start: aStart, end: aStart + 5 },
      { start: bStart, end: bStart + 5 },
      { start: cStart, end: cStart + 5 },
    ],
    [
      { text: "First line", x: 0, y: 0, width: 80, height: 20 },
      { text: "", x: 0, y: 20, width: 0, height: 20 },
      { text: "Check @a.ts and @b.ts", x: 0, y: 40, width: 180, height: 20 },
      { text: "here", x: 0, y: 60, width: 40, height: 20 },
      { text: "wrapped @c.ts\u200B", x: 0, y: 80, width: 110, height: 20 },
    ],
  );
  assert.equal(multiRows.length, 2);
  assert.equal(multiRows[0]?.lineY, 40);
  assert.deepEqual(
    multiRows[0]?.segments.map((s) => [s.kind, s.text]),
    [
      ["text", "Check "],
      ["pill", "@a.ts"],
      ["text", " and "],
      ["pill", "@b.ts"],
    ],
  );
  assert.equal(multiRows[1]?.lineY, 80);
  assert.deepEqual(
    multiRows[1]?.segments.map((s) => [s.kind, s.text]),
    [
      ["text", "wrapped "],
      ["pill", "@c.ts"],
    ],
  );

  // 3. Resilient while typing new characters after a pill before the next onTextLayout fires.
  const typingRows = mapPillsToMeasuredLines(
    "@quote-1 jehdis!",
    [{ start: 0, end: 8 }],
    [{ text: "@quote-1 jehdis", x: 0, y: 0, width: 120, height: 20 }],
  );
  assert.equal(typingRows.length, 1);
  assert.deepEqual(
    typingRows[0]?.segments.map((s) => [s.kind, s.text]),
    [["pill", "@quote-1"]],
  );
});

test("computeQuotePopoverTop defaults below selection, honors above setting, clamps to viewport, and avoids external toolbars", () => {
  // Below preferred: places below selection bottom + gap.
  assert.equal(
    computeQuotePopoverTop({
      anchorTop: 200,
      anchorBottom: 224,
      buttonHeight: 32,
      viewportHeight: 800,
      preferred: "below",
    }),
    234,
  );

  // Above preferred: places above selection top - buttonHeight - gap.
  assert.equal(
    computeQuotePopoverTop({
      anchorTop: 200,
      anchorBottom: 224,
      buttonHeight: 32,
      viewportHeight: 800,
      preferred: "above",
    }),
    158,
  );

  // Below preferred near bottom edge falls back above selection.
  assert.equal(
    computeQuotePopoverTop({
      anchorTop: 740,
      anchorBottom: 768,
      buttonHeight: 32,
      viewportHeight: 800,
      preferred: "below",
    }),
    698,
  );

  // Below preferred shifts beneath overlapping external toolbar.
  assert.equal(
    computeQuotePopoverTop({
      anchorTop: 200,
      anchorBottom: 224,
      buttonHeight: 32,
      viewportHeight: 800,
      preferred: "below",
      buttonLeft: 100,
      buttonWidth: 120,
      externalRect: { left: 90, right: 240, top: 230, bottom: 264 },
    }),
    270,
  );
});

test("attachlySettings schema defaults quoteButtonPosition below and dragTabToAttach false while preserving v1 docs", () => {
  assert.deepEqual(attachlySettings.schema.parse({}), {
    quoteButtonPosition: "below",
    dragTabToAttach: false,
  });
  assert.deepEqual(attachlySettings.schema.parse({ quoteButtonPosition: "above" }), {
    quoteButtonPosition: "above",
    dragTabToAttach: false,
  });
  assert.deepEqual(
    attachlySettings.schema.parse({ quoteButtonPosition: "below", dragTabToAttach: true }),
    {
      quoteButtonPosition: "below",
      dragTabToAttach: true,
    },
  );
});

test("quote-free mobile pills match in composer/sent lookup, strip synced quotes cleanly, and trim wrap trailing spaces", () => {
  const attachments = [
    {
      kind: "image",
      metadata: {
        id: "img-1",
        mimeType: "image/png",
        fileName: "Screenshot 2026-12-28 alle 20.09.36.png",
      },
    },
    {
      kind: "image",
      metadata: {
        id: "img-2",
        mimeType: "image/png",
        fileName: "Screenshot 2026-12-28 alle 20.11.51.png",
      },
    },
  ];
  const items = buildAttachmentMentionItems(attachments, new Set());
  const lookup = buildComposerPillLookup(items);

  // Unquoted token matches cleanly in composer lookup and sent-message lookup.
  const unquoted =
    "Check @Screenshot 2026-12-28 alle 20.09.36.png and @Screenshot 2026-12-28 alle 20.11.51.png now";
  const found = findPillRanges(unquoted, lookup);
  assert.equal(found.length, 2);
  assert.equal(found[0]?.displayLabel, "@Screenshot 2026-12-28 alle 20.09.36.png");
  assert.equal(found[1]?.displayLabel, "@Screenshot 2026-12-28 alle 20.11.51.png");

  // Deleting an attachment removes its unquoted mobile pill too.
  const nextAttachments = [attachments[1]!];
  const nextItems = buildAttachmentMentionItems(nextAttachments, new Set());
  const diff = diffAttachmentMentions({
    prevAttachments: attachments,
    prevItems: items,
    nextAttachments,
    nextItems,
  });
  const afterDel = applyAttachmentRemovalToText({
    text: unquoted,
    prevItems: items,
    removedTokens: diff.removedTokens,
    renamedTokens: diff.renamedTokens,
  });
  assert.equal(afterDel.changed, true);
  assert.equal(afterDel.text, "Check and @Screenshot 2026-12-28 alle 20.11.51.png now");

  // Synced quoted text from Mac strips quotes cleanly and inserts a boundary space when glued to text.
  const synced =
    'See @"Screenshot 2026-12-28 alle 20.09.36.png" and @"Screenshot 2026-12-28 alle 20.11.51.png"the text';
  const stripped = stripQuotesFromKnownPills({
    text: synced,
    lookup,
    selection: { start: synced.length, end: synced.length },
  });
  assert.equal(stripped.changed, true);
  assert.equal(
    stripped.text,
    "See @Screenshot 2026-12-28 alle 20.09.36.png and @Screenshot 2026-12-28 alle 20.11.51.png the text",
  );
  assert.equal(stripped.selection.start, stripped.text.length);

  // Wrapped multi-line pill trims trailing wrap space on line 1 so the box hugs the last visible word.
  const wrapText = "Text here @Screenshot 2026-12-28 alle 20.09.36.png after";
  const wrapPills = findPillRanges(wrapText, lookup);
  const rows = mapPillsToMeasuredLines(wrapText, wrapPills, [
    { text: "Text here ", x: 0, y: 0, width: 80, height: 20 },
    { text: "@Screenshot 2026-12-28 alle ", x: 0, y: 20, width: 220, height: 20 },
    { text: "20.09.36.png after", x: 0, y: 40, width: 150, height: 20 },
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows[0]?.segments.map((s) => [s.kind, s.text]),
    [["pill", "@Screenshot 2026-12-28 alle"]],
  );
  assert.deepEqual(
    rows[1]?.segments.map((s) => [s.kind, s.text]),
    [["pill", "20.09.36.png"]],
  );
});

test("cold-start plugin_resource quote attachments number contiguously, deduplicate, and tag as @quote-N", () => {
  const quote1Text = "Quoted from assistant message (@quote-1):\nEnable drag tabs into chat";
  const pluginQuote1 = {
    kind: "plugin_resource",
    sourceId: "quote",
    item: {
      id: "attachly-quote-1",
      identifier: "Quote #1 ·",
      title: "Enable drag tabs into chat",
      subtitle: "Assistant quote",
      url: "https://paseo.sh/attachly/quote",
      text: quote1Text,
      resourceType: "quote",
    },
  };

  // Next quote numbers contiguously (#2) after a cold-start plugin_resource quote.
  assert.equal(nextMessageQuoteNumber([pluginQuote1]), 2);
  // Also works with PluginComposerAttachment shape ({ sourceId, item }) returned by client.composers().
  assert.equal(
    nextMessageQuoteNumber([{ sourceId: "quote", item: pluginQuote1.item }]),
    2,
  );

  // Deduplicates identical quote added later as an agent_attachment.
  const dupAgentQuote = buildMessageQuoteAttachment({
    text: "Enable drag tabs into chat",
    source: "assistant",
    quoteNumber: 2,
  })!;
  const afterDup = appendMessageQuoteAttachment([pluginQuote1], dupAgentQuote);
  assert.equal(afterDup.length, 1);

  // Builds concise @quote-1 mention item and pill lookup entry.
  const items = buildAttachmentMentionItems([pluginQuote1], new Set());
  assert.equal(items.length, 1);
  assert.equal(items[0]?.insertToken, "@quote-1");
  assert.equal(items[0]?.tag, "Quote");
  assert.equal(items[0]?.tone, "quote");
  const lookup = buildComposerPillLookup(items);
  const pills = findPillRanges("Fix @quote-1 please", lookup);
  assert.equal(pills.length, 1);
  assert.equal(pills[0]?.displayLabel, "@quote-1");
});

test("stripNativePillSpaces normalizes legacy EN/EM spaces back to canonical ASCII spaces", () => {
  const legacy = "on mobile\u2003@1000063064.jpg\u2003there, and\u2002@shot.png\u2003now";
  assert.equal(
    stripNativePillSpaces(legacy),
    "on mobile @1000063064.jpg there, and @shot.png now",
  );
  assert.equal(stripNativePillSpaces("plain ascii text"), "plain ascii text");
});

test("computeNativeVerticalScale and computeNativePillRowMetrics eliminate Android multi-line drift and box bloat", () => {
  // 1. Calibrates StaticLayout (~20.9dp/line) against EditText DynamicLayout (~18.4dp/line).
  const scale = computeNativeVerticalScale({
    editLayoutHeight: 184,
    measuredContentHeight: 209,
    prevScale: 1,
  });
  assert.ok(Math.abs(scale - 184 / 209) < 0.0001);

  // 2. Ignores transient line-count mismatches (e.g. 1 vs 2 lines = 0.44, or 4 vs 5 lines = 0.80) and keeps prevScale.
  assert.equal(
    computeNativeVerticalScale({
      editLayoutHeight: 18.4,
      measuredContentHeight: 41.8,
      prevScale: scale,
    }),
    scale,
  );
  assert.equal(
    computeNativeVerticalScale({
      editLayoutHeight: 80,
      measuredContentHeight: 100,
      prevScale: scale,
    }),
    scale,
  );
  assert.equal(
    computeNativeVerticalScale({
      editLayoutHeight: 125,
      measuredContentHeight: 100,
      prevScale: scale,
    }),
    scale,
  );
  assert.equal(
    computeNativeVerticalScale({
      editLayoutHeight: 0,
      measuredContentHeight: 209,
      prevScale: 0.92,
    }),
    0.92,
  );

  // 3. Centers optically around [capTop, baseline] across both top and middle lines while
  //    clearing descenders and leaving a crisp inter-line gap between stacked pill rows.
  const line0 = computeNativePillRowMetrics({
    lineY: 0,
    lineHeight: 19.38,
    ascender: 16.0,
    descender: 3.38,
    capHeight: 12.46,
    scaleY: 1,
    isAndroid: true,
  });
  const line5 = computeNativePillRowMetrics({
    lineY: 96.9,
    lineHeight: 19.38,
    ascender: 16.0,
    descender: 3.38,
    capHeight: 12.46,
    scaleY: 1,
    isAndroid: true,
  });
  assert.equal(line0.explicitBoxHeight, true);
  assert.equal(line5.explicitBoxHeight, true);
  assert.ok(line0.height <= 19.38 - 1.09);
  assert.ok(line5.height <= 19.38 - 1.09);
  const l0CapTop = 0 + 16.0 - 12.46;
  const l5CapTop = 96.9 + 16.0 - 12.46;
  const l0TopPad = l0CapTop - line0.top;
  const l5TopPad = l5CapTop - line5.top;
  assert.ok(l0TopPad >= 1.6, `expected >= 1.6dp above caps on L0, got ${l0TopPad}`);
  assert.ok(Math.abs(l0TopPad - l5TopPad) < 0.01, "L0 and L5 top clearance must match");
  const l5BottomPad = line5.top + line5.height - (96.9 + 16.0);
  assert.ok(l5BottomPad >= 12.46 * 0.28 + 0.4, "bottom padding must clear p/g descenders");

  // 4. iOS keeps exact CoreText lineY and lineHeight untouched.
  assert.deepEqual(
    computeNativePillRowMetrics({
      lineY: 60,
      lineHeight: 20,
      ascender: 15,
      descender: 5,
      capHeight: 12,
      scaleY: 1,
      isAndroid: false,
    }),
    { top: 60, height: 20, explicitBoxHeight: false },
  );
});

test("resolveEditingActiveMention pillifies immediately on autocomplete pick or boundary keystroke while preserving active typing", () => {
  // 1. Autocomplete selection in mid-sentence: suppressedStart clears active mention on frame 0.
  assert.equal(
    resolveEditingActiveMention({
      source: "this much @1000063093.jpg offcentered",
      activeMention: { start: 10, end: 11, query: "" },
      prevSource: "this much @ offcentered",
      suppressedStart: 10,
    }),
    null,
  );

  // 2. Typing space at end of mention clears active mention on frame 0.
  assert.equal(
    resolveEditingActiveMention({
      source: "see @1000063093.jpg ",
      activeMention: { start: 4, end: 19, query: "1000063093.jpg" },
      prevSource: "see @1000063093.jpg",
    }),
    null,
  );

  // 3. Typing an extra space mid-sentence clears active mention on frame 0.
  assert.equal(
    resolveEditingActiveMention({
      source: "see @1000063093.jpg  now",
      activeMention: { start: 4, end: 19, query: "1000063093.jpg" },
      prevSource: "see @1000063093.jpg now",
    }),
    null,
  );

  // 4. Typing punctuation (comma) after mention clears active mention on frame 0.
  assert.equal(
    resolveEditingActiveMention({
      source: "see @1000063093.jpg,",
      activeMention: { start: 4, end: 19, query: "1000063093.jpg" },
      prevSource: "see @1000063093.jpg",
    }),
    null,
  );

  // 5. Continuing to type more filename characters keeps the mention editable.
  assert.deepEqual(
    resolveEditingActiveMention({
      source: "see @1000063093.jpg.bak",
      activeMention: { start: 4, end: 19, query: "1000063093.jpg" },
      prevSource: "see @1000063093.jpg",
    }),
    { start: 4, end: 23, query: "1000063093.jpg.bak" },
  );

  // 6. Unchanged mid-sentence mention keeps cursor editable before existing space.
  const existing = { start: 4, end: 19, query: "1000063093.jpg" };
  assert.deepEqual(
    resolveEditingActiveMention({
      source: "see @1000063093.jpg now",
      activeMention: existing,
      prevSource: "see @1000063093.jpg now",
    }),
    existing,
  );
});

test("computeNativePillBoxFrames maps segment widths onto symmetric pill boxes without trailing-text distortion", () => {
  const rows = mapPillsToMeasuredLines(
    "doesn't have an outline @Screenshot\n2026-12-29 alle 01.02.20.png like",
    [
      { start: 24, end: 35 },
      { start: 36, end: 64 },
    ],
    [
      { text: "doesn't have an outline @Screenshot\n", x: 0, y: 0, width: 253.2, height: 20 },
      { text: "2026-12-29 alle 01.02.20.png like", x: 0, y: 20, width: 253.2, height: 20 },
    ],
  );
  assert.equal(rows.length, 2);

  const frames0 = computeNativePillBoxFrames({
    segments: rows[0]!.segments,
    segmentWidths: [170, 83.2],
    overhangX: 4,
  });
  assert.equal(frames0.length, 1);
  assert.equal(frames0[0]!.key, "l0-p24");
  assert.ok(Math.abs(frames0[0]!.left - 166) < 0.001);
  assert.ok(Math.abs(frames0[0]!.width - 91.2) < 0.001);

  // Left-edge pills keep full symmetric overhangX (-4) inside the clip bleed area.
  const frames1 = computeNativePillBoxFrames({
    segments: rows[1]!.segments,
    segmentWidths: [214],
    overhangX: 4,
  });
  assert.deepEqual(frames1, [{ key: "l1-p0", left: -4, width: 222 }]);

  // Right-edge clamp keeps right border inside bleed bounds without affecting left overhang.
  const clampedEnd = computeNativePillBoxFrames({
    segments: [
      { kind: "text", text: "see ", key: "l0-t0" },
      { kind: "pill", text: "@very-long.png", key: "l0-p4" },
    ],
    segmentWidths: [40, 260],
    overhangX: 4,
    maxRight: 302,
  });
  assert.deepEqual(clampedEnd, [{ key: "l0-p4", left: 36, width: 266 }]);

  // Missing segment width returns empty so caller falls back to last stable frames cleanly.
  assert.deepEqual(
    computeNativePillBoxFrames({
      segments: rows[0]!.segments,
      segmentWidths: [170, undefined],
      overhangX: 4,
    }),
    [],
  );
});

test("extractPromptTextAttachments recovers Paseo 0.23 single-newline quotes and multi-block attachments", () => {
  // Verbatim Paseo 0.23.0 single-newline quote format from paseo.db.
  const singleNlQuote = extractPromptTextAttachments(
    "and both on mobile and pc clicking the backspace after the pill should delete it entirely!",
    "and both on mobile and pc clicking the backspace after the pill should delete it entirely!\nQuoted from assistant message (@quote-1):\ns and pad",
  );
  assert.equal(singleNlQuote.length, 1);
  assert.equal(singleNlQuote[0]?.title, "Quote #1 · s and pad");
  assert.equal(singleNlQuote[0]?.text, "Quoted from assistant message (@quote-1):\ns and pad");

  // Multi-line quoted body separated by single newline from displayText.
  const multiLineQuote = extractPromptTextAttachments(
    "it looks good after the message has been sent tho @1000063103.jpg",
    "it looks good after the message has been sent tho @1000063103.jpg\nQuoted from user message (@quote-1):\nLine 1\n@1000063101.jpg\nLine 3",
  );
  assert.equal(multiLineQuote.length, 1);
  assert.equal(
    multiLineQuote[0]?.text,
    "Quoted from user message (@quote-1):\nLine 1\n@1000063101.jpg\nLine 3",
  );

  // Multiple attachment blocks separated by single newlines AND legacy double newlines.
  const mixed = extractPromptTextAttachments(
    "Check both",
    "Check both\nWorkspace file: src/a.ts\nLines: 10-20\nQuoted from assistant message (@quote-1):\nFirst para\n\nSecond para\n\nPath reference (folder): /tmp/demo",
  );
  assert.equal(mixed.length, 3);
  assert.equal(mixed[0]?.text, "Workspace file: src/a.ts\nLines: 10-20");
  assert.equal(mixed[1]?.text, "Quoted from assistant message (@quote-1):\nFirst para\n\nSecond para");
  assert.equal(mixed[2]?.text, "Path reference (folder): /tmp/demo");
});

test("formatComposerPillDisplay, offset mapping, solid-block cursor snapping, and atomic display backspace work seamlessly", () => {
  const attachments = [
    { kind: "image", metadata: { id: "1", mimeType: "image/jpeg", fileName: "a.jpg" } },
    { kind: "image", metadata: { id: "2", mimeType: "image/jpeg", fileName: "b.jpg" } },
  ];
  const lookup = buildComposerPillLookup(buildAttachmentMentionItems(attachments, new Set()));

  // 1. Pure-ASCII double spaces on bordered sides + 3 spaces between adjacent pills, round-tripping cleanly.
  const canonical = "here @a.jpg @b.jpg end";
  const pills = findPillRanges(canonical, lookup);
  const formatted = formatComposerPillDisplay(canonical, pills);
  assert.equal(formatted.displayText, "here  @a.jpg   @b.jpg  end");
  assert.equal(formatted.pills.length, 2);
  assert.equal(formatted.pills[0]!.blockStart, 5);
  assert.equal(formatted.pills[0]!.blockEnd, 13);
  assert.equal(formatted.pills[1]!.blockStart, 14);
  assert.equal(formatted.pills[1]!.blockEnd, 22);
  assert.equal(
    stripComposerPillPadSpaces(formatted.displayText, findPillRanges(formatted.displayText, lookup)),
    canonical,
  );

  // 2. Canonical <-> display offset round-trip on all outer positions.
  for (const cPos of [0, 4, 5, 11, 12, 18, 19, canonical.length]) {
    const dPos = mapCanonicalOffsetToDisplay(cPos, formatted);
    assert.equal(mapDisplayOffsetToCanonical(dPos, formatted.padPositions), cPos);
  }

  // 3. Solid-block cursor snapping: direct taps snap to nearer outer border, directional moves jump over pill.
  // Direct tap on left half of @a.jpg (pos 8 inside [5, 13]) from far away (pos 0) -> snaps to nearer blockStart (5).
  assert.deepEqual(
    snapNativeComposerSelection({
      selection: { start: 8, end: 8 },
      prevSelection: { start: 0, end: 0 },
      pills: formatted.pills,
    }),
    { start: 5, end: 5, snapped: true },
  );
  // Stepping right from blockStart (5 -> 6) jumps over the whole pill to blockEnd (13).
  assert.deepEqual(
    snapNativeComposerSelection({
      selection: { start: 6, end: 6 },
      prevSelection: { start: 5, end: 5 },
      pills: formatted.pills,
    }),
    { start: 13, end: 13, snapped: true },
  );
  // Direct tap on right half of @a.jpg (pos 11 inside [5, 13]) -> snaps to blockEnd (13).
  assert.deepEqual(
    snapNativeComposerSelection({
      selection: { start: 11, end: 11 },
      prevSelection: { start: 0, end: 0 },
      pills: formatted.pills,
    }),
    { start: 13, end: 13, snapped: true },
  );
  // Stepping left from blockEnd (13 -> 12) jumps over the whole pill to blockStart (5).
  assert.deepEqual(
    snapNativeComposerSelection({
      selection: { start: 12, end: 12 },
      prevSelection: { start: 13, end: 13 },
      pills: formatted.pills,
    }),
    { start: 5, end: 5, snapped: true },
  );
  // Range selection ending inside a pill expands to cover the entire pill block.
  assert.deepEqual(
    snapNativeComposerSelection({
      selection: { start: 0, end: 9 },
      prevSelection: null,
      pills: formatted.pills,
    }),
    { start: 0, end: 13, snapped: true },
  );

  // 4. Atomic Backspace from blockEnd (deletes right pad) or trailing outer space deletes whole pill cleanly.
  const singleCanon = "here @a.jpg and";
  const singleFmt = formatComposerPillDisplay(singleCanon, findPillRanges(singleCanon, lookup));
  // Display: "here  @a.jpg  and" (blockStart=5, start=6, end=12, blockEnd=13, outer space=13).
  // Delete right pad (idx 12):
  const delAtBlockEnd = computeNativeComposerDisplayBackspace({
    prevDisplay: singleFmt.displayText,
    nextDisplay: singleFmt.displayText.slice(0, 12) + singleFmt.displayText.slice(13),
    prevPills: singleFmt.pills,
    prevCursor: 13,
  });
  assert.deepEqual(delAtBlockEnd, { displayText: "here and", cursor: 5 });

  // Delete from blockEnd even when extra spaces follow the pill ("here  @a.jpg   and").
  const multiSpaceFmt = formatComposerPillDisplay(
    "here @a.jpg  and",
    findPillRanges("here @a.jpg  and", lookup),
  );
  assert.equal(multiSpaceFmt.displayText, "here  @a.jpg   and");
  const delAtBlockEndMultiSpace = computeNativeComposerDisplayBackspace({
    prevDisplay: multiSpaceFmt.displayText,
    nextDisplay: "here  @a.jpg  and",
    prevPills: multiSpaceFmt.pills,
    prevCursor: multiSpaceFmt.pills[0]!.blockEnd,
  });
  assert.deepEqual(delAtBlockEndMultiSpace, { displayText: "here  and", cursor: 5 });
  // Whereas deleting the 3rd space from after all spaces leaves the pill intact.
  assert.equal(
    computeNativeComposerDisplayBackspace({
      prevDisplay: multiSpaceFmt.displayText,
      nextDisplay: "here  @a.jpg  and",
      prevPills: multiSpaceFmt.pills,
      prevCursor: multiSpaceFmt.pills[0]!.blockEnd + 2,
    }),
    null,
  );

  // Delete outer space before pill from blockStart (idx 4):
  const delBeforePill = computeNativeComposerDisplayBackspace({
    prevDisplay: singleFmt.displayText,
    nextDisplay: singleFmt.displayText.slice(0, 4) + singleFmt.displayText.slice(5),
    prevPills: singleFmt.pills,
  });
  assert.deepEqual(delBeforePill, { displayText: "here@a.jpg  and", cursor: 4 });

  // 5. Typing right at blockStart or blockEnd preserves exact post-edit cursor when pad spaces restore.
  const typedRightRaw = "here  @a.jpg R and";
  const typedRightRawPills = findPillRanges(typedRightRaw, lookup);
  const typedRightRawCursor = inferPostEditCursor(singleFmt.displayText, typedRightRaw, 13);
  assert.equal(typedRightRawCursor, 14);
  const typedRightCanon = stripComposerPillPadSpaces(typedRightRaw, typedRightRawPills);
  assert.equal(typedRightCanon, "here @a.jpg R and");
  const typedRightCanonCursor = mapDisplayOffsetToCanonical(
    typedRightRawCursor,
    collectComposerPadPositions(typedRightRaw, typedRightRawPills),
  );
  assert.equal(typedRightCanonCursor, 13);
  const typedRightNext = formatComposerPillDisplay(
    typedRightCanon,
    findPillRanges(typedRightCanon, lookup),
  );
  assert.equal(typedRightNext.displayText, "here  @a.jpg  R and");
  assert.equal(mapCanonicalOffsetToDisplay(typedRightCanonCursor, typedRightNext), 15);
  assert.equal(typedRightNext.displayText.slice(0, 15), "here  @a.jpg  R");

  const typedLeftRaw = "here L @a.jpg  and";
  const typedLeftRawPills = findPillRanges(typedLeftRaw, lookup);
  const typedLeftRawCursor = inferPostEditCursor(singleFmt.displayText, typedLeftRaw, 5);
  assert.equal(typedLeftRawCursor, 6);
  const typedLeftCanon = stripComposerPillPadSpaces(typedLeftRaw, typedLeftRawPills);
  assert.equal(typedLeftCanon, "here L @a.jpg and");
  const typedLeftCanonCursor = mapDisplayOffsetToCanonical(
    typedLeftRawCursor,
    collectComposerPadPositions(typedLeftRaw, typedLeftRawPills),
  );
  const typedLeftNext = formatComposerPillDisplay(
    typedLeftCanon,
    findPillRanges(typedLeftCanon, lookup),
  );
  assert.equal(typedLeftNext.displayText, "here L  @a.jpg  and");
  assert.equal(mapCanonicalOffsetToDisplay(typedLeftCanonCursor, typedLeftNext), 6);
  assert.equal(typedLeftNext.displayText.slice(0, 6), "here L");

  // 6. Adaptive compact overhang avoids overlapping glued punctuation like `@a.jpg,`.
  const punctFrames = computeNativePillBoxFrames({
    segments: [
      { kind: "text", text: "see ", key: "l0-t0" },
      { kind: "pill", text: "@a.jpg", key: "l0-p4" },
    ],
    segmentWidths: [30, 50],
    overhangX: 4.5,
    compactOverhangX: 2.5,
    lineText: "see @a.jpg,",
  });
  assert.deepEqual(punctFrames, [{ key: "l0-p4", left: 25.5, width: 57 }]);
});

test("stepAndroidFontScaleCalibration converges in 1 step on PasteInput 14sp vs 15sp mismatch and stays bounded", () => {
  // 1. Android Fabric PasteInput (14sp default) vs baseStyle fontSize=15: tries 14/15 first and locks in 1 step.
  const s0 = createInitialAndroidFontScaleCalibration(1);
  const s1 = stepAndroidFontScaleCalibration({
    state: s0,
    editLayoutHeight: 184.92,
    measuredContentHeight: 213.85,
    measuredLineCount: 11,
    baseFontSize: 15,
  });
  assert.equal(s1.converged, false);
  assert.ok(Math.abs(s1.scale - 14 / 15) < 0.0005);
  const s2 = stepAndroidFontScaleCalibration({
    state: s1,
    editLayoutHeight: 184.92,
    measuredContentHeight: 184.92,
    measuredLineCount: 10,
    baseFontSize: 15,
  });
  assert.equal(s2.converged, true);
  assert.equal(s2.scale, s1.scale);

  // 2. Standard Pixel where EditText and <Text> match 1:1 converges immediately without shifting scale.
  const pixel = stepAndroidFontScaleCalibration({
    state: createInitialAndroidFontScaleCalibration(1),
    editLayoutHeight: 80.0,
    measuredContentHeight: 80.5,
    measuredLineCount: 4,
    baseFontSize: 15,
  });
  assert.equal(pixel.converged, true);
  assert.equal(pixel.scale, 1);

  // 3. Same line-count mismatch without baseFontSize override steps directly to ratio.
  const twoLine = stepAndroidFontScaleCalibration({
    state: createInitialAndroidFontScaleCalibration(1),
    editLayoutHeight: 40.5,
    measuredContentHeight: 43.3,
    measuredLineCount: 2,
  });
  assert.equal(twoLine.converged, false);
  assert.ok(Math.abs(twoLine.scale - 40.5 / 43.3) < 0.001);

  // 4. Quantized integer-px staircase terminates within max attempts and picks the best seen scale.
  let st = createInitialAndroidFontScaleCalibration(1);
  for (let i = 0; i < 10 && !st.converged; i += 1) {
    const simHeight = st.scale >= 0.92 ? 164.0 : 155.0;
    st = stepAndroidFontScaleCalibration({
      state: st,
      editLayoutHeight: 162.0,
      measuredContentHeight: simHeight,
      measuredLineCount: 8,
    });
  }
  assert.equal(st.converged, true);
  assert.ok(st.attempts <= 6);
  assert.ok(st.scale >= 0.92);
});
