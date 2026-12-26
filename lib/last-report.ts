import type { BbPluginApi } from "@get-bb/plugin-sdk";

// `threads.output` is empty when the last turn ended without a message,
// although an earlier turn has a full report.
type EventReader = BbPluginApi["sdk"]["threads"]["events"]["list"];
type Row = Awaited<ReturnType<EventReader>>[number];
// `later` means the thread worked again afterwards and left no full report.
export type Report = { text: string; completedAt: number; later: boolean };
export type Reply = {
  threadId: string;
  turnId: string;
  seq: number;
  completedAt: number;
};

const page = 20;
const maxPages = 5;

// The last root agentMessage of a completed turn. Everything before it in the
// same turn is commentary written during the work.
async function finalMessage(read: EventReader, end: Row, signal: AbortSignal) {
  if (end.scope.kind !== "turn") return;
  let beforeSeq = end.seq;
  let limit = 1;
  for (;;) {
    signal.throwIfAborted();
    const rows = await read({
      threadId: end.threadId,
      order: "desc",
      beforeSeq,
      types: ["item/completed", "turn/started"],
      limit,
      signal,
    });
    for (const event of rows) {
      if (
        event.scope.kind !== "turn" ||
        event.scope.turnId !== end.scope.turnId
      )
        continue;
      if (event.type === "turn/started") return;
      if (event.type !== "item/completed") continue;
      const item = event.data.item;
      if (item.type !== "agentMessage" || item.parentToolCallId != null)
        continue;
      return item.text.trim() || undefined;
    }
    const last = rows.at(-1);
    if (!last || rows.length < limit || last.seq >= beforeSeq) return;
    beforeSeq = last.seq;
    limit = 12;
  }
}

export async function completedReply(
  read: EventReader,
  threadId: string,
  signal: AbortSignal,
  expected?: Reply,
) {
  const [end] = await read({
    threadId,
    order: "desc",
    types: ["turn/completed", "turn/started"],
    limit: 1,
    signal,
    ...(expected && { beforeSeq: expected.seq + 1 }),
  });
  if (
    !end ||
    end.type !== "turn/completed" ||
    end.threadId !== threadId ||
    end.scope.kind !== "turn" ||
    end.data.status !== "completed"
  )
    return;
  const reply = {
    threadId,
    turnId: end.scope.turnId,
    seq: end.seq,
    completedAt: end.createdAt,
  };
  if (
    expected &&
    (expected.seq !== reply.seq ||
      expected.turnId !== reply.turnId ||
      expected.completedAt !== reply.completedAt)
  )
    return;
  const text = await finalMessage(read, end, signal);
  if (text)
    return {
      reply,
      report: { text, completedAt: end.createdAt, later: false },
    };
}

export async function lastReport(
  read: EventReader,
  threadId: string,
  signal: AbortSignal,
): Promise<Report | undefined> {
  let beforeSeq: number | undefined;
  let later = false;
  for (let n = 0; n < maxPages; n++) {
    signal.throwIfAborted();
    const ends = await read({
      threadId,
      order: "desc",
      types: ["turn/completed"],
      ...(beforeSeq ? { beforeSeq } : {}),
      limit: page,
      signal,
    });
    for (const end of ends) {
      if (end.type !== "turn/completed") continue;
      const text =
        end.data.status === "completed" &&
        (await finalMessage(read, end, signal));
      if (text) return { text, completedAt: end.createdAt, later };
      later = true;
    }
    const last = ends.at(-1);
    if (!last || ends.length < page) return;
    beforeSeq = last.seq;
  }
}
