import assert from "node:assert/strict";
import test from "node:test";
import {
  extractComposerAttachments,
  extractComposerFromFiber,
  type ReactFiberLike,
} from "./composer-fiber.ts";

function makeComposerProps(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    agentId: "agent-1",
    serverId: "server-1",
    attachments: [],
    onChangeAttachments: () => undefined,
    onChangeText: () => undefined,
    textSource: {
      subscribe: () => () => undefined,
      getSnapshot: () => "",
    },
    ...overrides,
  };
}

test("extractComposerFromFiber walks up from host input to Composer fiber", () => {
  const onChangeAttachments = () => undefined;
  const hostRoot: ReactFiberLike = { tag: 3, return: null };
  hostRoot.stateNode = { current: hostRoot };
  const composerFiber: ReactFiberLike = {
    return: hostRoot,
    memoizedProps: makeComposerProps({ agentId: "a-42", serverId: "s-9", onChangeAttachments }),
  };
  const messageInputFiber: ReactFiberLike = {
    return: composerFiber,
    memoizedProps: { placeholder: "Message" },
  };
  const textareaFiber: ReactFiberLike = {
    return: messageInputFiber,
    memoizedProps: { "data-composer-input": "" },
  };

  const resolved = extractComposerFromFiber(textareaFiber);
  assert.ok(resolved);
  assert.equal(resolved.agentId, "a-42");
  assert.equal(resolved.serverId, "s-9");
  assert.equal(resolved.onChangeAttachments, onChangeAttachments);
});

test("extractComposerFromFiber switches to live current tree when DOM fiber points at stale alternate", () => {
  const staleSetter = () => undefined;
  const liveSetter = () => undefined;

  const fiberRoot: { current: ReactFiberLike | null } = { current: null };
  const staleRoot: ReactFiberLike = { tag: 3, return: null, stateNode: fiberRoot };
  const liveRoot: ReactFiberLike = {
    tag: 3,
    return: null,
    stateNode: fiberRoot,
    alternate: staleRoot,
  };
  staleRoot.alternate = liveRoot;
  fiberRoot.current = liveRoot;

  const staleComposer: ReactFiberLike = {
    return: staleRoot,
    memoizedProps: makeComposerProps({
      agentId: "old-agent",
      readOnly: true,
      onChangeAttachments: staleSetter,
    }),
  };
  const liveComposer: ReactFiberLike = {
    return: liveRoot,
    memoizedProps: makeComposerProps({
      agentId: "new-agent",
      readOnly: false,
      onChangeAttachments: liveSetter,
    }),
    alternate: staleComposer,
  };
  staleComposer.alternate = liveComposer;

  // Simulate host fiber that bailed out (no alternate of its own) while Composer re-rendered.
  const bailedOutInput: ReactFiberLike = {
    return: staleComposer,
    memoizedProps: { "data-composer-input": "" },
  };

  const resolved = extractComposerFromFiber(bailedOutInput);
  assert.ok(resolved);
  assert.equal(resolved.agentId, "new-agent");
  assert.equal(resolved.onChangeAttachments, liveSetter);
});

test("extractComposerFromFiber rejects readOnly and terminal composers", () => {
  for (const overrides of [
    { readOnly: true },
    { inputMode: "readOnly" },
    { inputMode: "terminal" },
  ]) {
    const composerFiber: ReactFiberLike = {
      return: null,
      memoizedProps: makeComposerProps(overrides),
    };
    const inputFiber: ReactFiberLike = { return: composerFiber, memoizedProps: {} };
    assert.equal(extractComposerFromFiber(inputFiber), null);
  }
});

test("extractComposerFromFiber returns null when no Composer ancestor exists", () => {
  const leaf: ReactFiberLike = {
    return: { return: null, memoizedProps: { foo: "bar" } },
    memoizedProps: {},
  };
  assert.equal(extractComposerFromFiber(leaf), null);
  assert.equal(extractComposerFromFiber(null), null);
});

const MOCK_REACT_EL = Symbol.for("react.transitional.element");

function makeElement(type: unknown, props: Record<string, unknown>) {
  return { $$typeof: MOCK_REACT_EL, type, props };
}

test("extractComposerAttachments reads attachments from direct MessageInput subtree", () => {
  const attachments = [{ kind: "workspace_file", path: "tmp/forkly-context.png" }];
  const tree = [
    makeElement("ForgeAutoAttach", { text: {} }),
    makeElement("RenderProfile", {
      id: "MessageInput",
      children: makeElement("MessageInput", {
        attachments,
        attachmentSlot: makeElement("View", {}),
        onKeyPress: () => false,
        cwd: "/repo",
      }),
    }),
  ];

  assert.equal(extractComposerAttachments(tree), attachments);
});

test("extractComposerAttachments unwraps nested plugin wrapper prop bags like __vocallyProps", () => {
  const attachments = [{ kind: "workspace_file", path: "tmp/forkly-context.png" }];
  const origMessageInputProps = {
    attachments,
    attachmentSlot: makeElement("View", {}),
    onKeyPress: () => false,
    cwd: "/repo",
  };
  const tree = [
    makeElement("RenderProfile", {
      id: "MessageInput",
      children: makeElement("VocallyMessageInputWrapper", {
        __vocallyOrigType: { $$typeof: Symbol.for("react.memo"), type: () => null },
        __vocallyOrigFn: () => null,
        __vocallyProps: origMessageInputProps,
      }),
    }),
  ];

  assert.equal(extractComposerAttachments(tree), attachments);
});

test("extractComposerAttachments falls back to sibling ComposerGithubPicker selectedAttachments", () => {
  const attachments = [{ kind: "workspace_file", path: "tmp/forkly-context.png" }];
  const tree = [
    makeElement("RenderProfile", {
      id: "MessageInput",
      children: makeElement("OpaqueThirdPartyWrapper", {}),
    }),
    makeElement("ComposerGithubPicker", {
      selectedAttachments: attachments,
      onToggleItem: () => undefined,
      changeRequestContext: null,
    }),
  ];

  assert.equal(extractComposerAttachments(tree), attachments);
});

test("extractComposerAttachments returns stable empty array for unrelated or empty subtrees", () => {
  const a = extractComposerAttachments([makeElement("View", { foo: "bar" })]);
  const b = extractComposerAttachments(null);
  assert.deepEqual(a, []);
  assert.equal(a, b);
});
