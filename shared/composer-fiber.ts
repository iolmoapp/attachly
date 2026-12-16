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
  onChangeAttachments: OnChangeAttachmentsFn;
}

const MAX_FIBER_WALK = 120;
const MAX_ROOT_WALK = 300;
const HOST_ROOT_TAG = 3;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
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
      onChangeAttachments: props.onChangeAttachments as OnChangeAttachmentsFn,
    };
  }
  return null;
}
