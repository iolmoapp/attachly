export interface ReactFiberLike {
  tag?: number;
  return?: ReactFiberLike | null;
  alternate?: ReactFiberLike | null;
  memoizedProps?: Record<string, unknown> | null;
  stateNode?: { current?: ReactFiberLike | null } | unknown;
}

export type AttachmentsUpdater = (prev: readonly unknown[]) => readonly unknown[];
export type OnChangeAttachmentsFn = (next: readonly unknown[] | AttachmentsUpdater) => void;

export interface ResolvedComposerProps {
  agentId: string;
  serverId: string;
  workspaceId?: string;
  onChangeAttachments: OnChangeAttachmentsFn;
}

const MAX_FIBER_WALK = 120;
const MAX_ROOT_WALK = 300;
const MAX_ELEMENT_DEPTH = 6;
const MAX_WRAPPER_BAG_DEPTH = 4;
const HOST_ROOT_TAG = 3;
const WRAPPED_PROPS_KEY_RE = /(?:^|[_a-zA-Z])props$/i;
const EMPTY_ATTACHMENTS: readonly unknown[] = Object.freeze([]);

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function isMessageInputPropsBag(props: Record<string, unknown>): boolean {
  return (
    Array.isArray(props.attachments) &&
    "attachmentSlot" in props &&
    "onKeyPress" in props &&
    "cwd" in props
  );
}

function isGithubPickerPropsBag(props: Record<string, unknown>): boolean {
  return (
    Array.isArray(props.selectedAttachments) &&
    typeof props.onToggleItem === "function" &&
    "changeRequestContext" in props
  );
}

function extractMessageInputAttachmentsFromProps(
  props: Record<string, unknown>,
  seen: WeakSet<object>,
  bagDepth = 0,
): readonly unknown[] | null {
  if (bagDepth > MAX_WRAPPER_BAG_DEPTH || seen.has(props)) return null;
  seen.add(props);
  if (isMessageInputPropsBag(props)) {
    return props.attachments as readonly unknown[];
  }
  // Unwrap plugin JSX wrappers that pack original MessageInput props into a nested bag (e.g. __vocallyProps).
  for (const [key, value] of Object.entries(props)) {
    if (!WRAPPED_PROPS_KEY_RE.test(key) || !value || typeof value !== "object" || Array.isArray(value)) {
      continue;
    }
    if ("$$typeof" in value) continue;
    const nested = extractMessageInputAttachmentsFromProps(
      value as Record<string, unknown>,
      seen,
      bagDepth + 1,
    );
    if (nested !== null) return nested;
  }
  return null;
}

function findMessageInputAttachments(
  node: unknown,
  seen: WeakSet<object>,
  depth = 0,
): readonly unknown[] | null {
  if (depth > MAX_ELEMENT_DEPTH || !node) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findMessageInputAttachments(item, seen, depth + 1);
      if (found !== null) return found;
    }
    return null;
  }
  const el = asRecord(node);
  const props = el && ("$$typeof" in el || "type" in el) ? asRecord(el.props) : null;
  if (!props) return null;
  const fromSelf = extractMessageInputAttachmentsFromProps(props, seen);
  if (fromSelf !== null) return fromSelf;
  return findMessageInputAttachments(props.children, seen, depth + 1);
}

function findGithubPickerAttachments(node: unknown, depth = 0): readonly unknown[] | null {
  if (depth > MAX_ELEMENT_DEPTH || !node) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = findGithubPickerAttachments(item, depth + 1);
      if (found !== null) return found;
    }
    return null;
  }
  const el = asRecord(node);
  const props = el && ("$$typeof" in el || "type" in el) ? asRecord(el.props) : null;
  if (!props) return null;
  if (isGithubPickerPropsBag(props)) {
    return props.selectedAttachments as readonly unknown[];
  }
  return findGithubPickerAttachments(props.children, depth + 1);
}

/** Extracts `attachments` from ComposerAutocompleteBinding's children, tolerating plugin wrappers around MessageInput. */
export function extractComposerAttachments(node: unknown): readonly unknown[] {
  const fromMessageInput = findMessageInputAttachments(node, new WeakSet<object>());
  if (fromMessageInput !== null) return fromMessageInput;
  return findGithubPickerAttachments(node) ?? EMPTY_ATTACHMENTS;
}

function isComposerShape(props: unknown): props is Record<string, unknown> {
  const rec = asRecord(props);
  if (!rec) return false;
  const textSource = asRecord(rec.textSource);
  return Boolean(
    typeof rec.agentId === "string" &&
      typeof rec.serverId === "string" &&
      Array.isArray(rec.attachments) &&
      typeof rec.onChangeAttachments === "function" &&
      typeof rec.onChangeText === "function" &&
      textSource &&
      typeof textSource.subscribe === "function" &&
      typeof textSource.getSnapshot === "function",
  );
}

function isInteractiveComposerProps(props: unknown): props is Record<string, unknown> {
  if (!isComposerShape(props)) return false;
  return (
    props.readOnly !== true && props.inputMode !== "readOnly" && props.inputMode !== "terminal"
  );
}

/** Resolves a fiber to the currently committed tree when React double-buffering left DOM pointing at alternate. */
function toCurrentFiber(fiber: ReactFiberLike): ReactFiberLike {
  if (!fiber.alternate) return fiber;
  let root: ReactFiberLike = fiber;
  for (let i = 0; i < MAX_ROOT_WALK && root.return; i += 1) {
    root = root.return;
  }
  if (root.tag === HOST_ROOT_TAG) {
    const stateNode = asRecord(root.stateNode);
    const currentRoot = stateNode?.current as ReactFiberLike | null | undefined;
    if (currentRoot && currentRoot !== root) {
      return fiber.alternate;
    }
  }
  return fiber;
}

/** Walks up from a composer input's React fiber to extract the enclosing Composer's live attachment setter. */
export function extractComposerFromFiber(
  startFiber: ReactFiberLike | null,
): ResolvedComposerProps | null {
  if (!startFiber) return null;
  let fiber: ReactFiberLike | null = toCurrentFiber(startFiber);
  for (let depth = 0; fiber && depth < MAX_FIBER_WALK; depth += 1, fiber = fiber.return ?? null) {
    if (!isComposerShape(fiber.memoizedProps)) continue;
    const liveFiber = toCurrentFiber(fiber);
    const props = isComposerShape(liveFiber.memoizedProps)
      ? liveFiber.memoizedProps
      : fiber.memoizedProps;
    if (!isInteractiveComposerProps(props)) return null;
    return {
      agentId: props.agentId as string,
      serverId: props.serverId as string,
      ...(typeof props.workspaceId === "string" && props.workspaceId
        ? { workspaceId: props.workspaceId }
        : {}),
      onChangeAttachments: props.onChangeAttachments as OnChangeAttachmentsFn,
    };
  }
  return null;
}
