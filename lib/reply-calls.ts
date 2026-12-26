import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { invitationTitle, type Granted, type Thread } from "./desk.ts";
import { completedReply, type Reply } from "./last-report.ts";

const maxEventAge = 60_000;
const lifetime = 10 * 60_000;

export function replyCalls(
  bb: BbPluginApi,
  allowed: Granted,
  enabled: () => Promise<boolean>,
  connected: () => Promise<boolean>,
  invite: (
    title: string,
    signal: AbortSignal,
    threadId: string,
  ) => Promise<boolean>,
  launch: (
    signal: AbortSignal,
    reply: Reply,
    title?: string | null,
  ) => Promise<string>,
  standalone?: (
    source: Thread,
    reply: Reply,
    signal: AbortSignal,
    status: (value: string) => void,
  ) => Promise<string | undefined>,
) {
  let session = new AbortController();
  let current: { reply: Reply; acceptedAt: number } | undefined;
  let pending = Promise.resolve();
  let outcome = "waiting for a reply";
  const seen = new Map<string, number>();
  const recent = () =>
    current && Date.now() - current.acceptedAt < lifetime
      ? current.reply
      : undefined;

  function reset() {
    session.abort();
    session = new AbortController();
    current = undefined;
    outcome = "waiting for a reply";
  }
  bb.onDispose(() => session.abort());

  async function show(reply: Reply, round: AbortSignal) {
    if (round.aborted || Date.now() - reply.completedAt >= lifetime) return;
    const signal = AbortSignal.any([round, AbortSignal.timeout(60_000)]);
    const [source] = await allowed.list(signal, reply.threadId);
    if (!source || signal.aborted) return;
    if (standalone) {
      const status = (value: string) => {
        if (!round.aborted) outcome = value;
      };
      const result = await standalone(source, reply, round, status);
      if (result !== undefined) {
        status(result);
        return;
      }
      if (round.aborted) return;
    }
    if (!(await connected())) {
      if (!signal.aborted) {
        outcome = "skipped, tunnel disconnected";
        bb.log.warn("Skipped Dot call because the tunnel is not connected.");
      }
      return;
    }
    if (signal.aborted) return;
    outcome = "incoming call";
    const accepted = await invite(invitationTitle(source), signal, source.id);
    if (signal.aborted) return;
    if (!accepted) {
      outcome = "dismissed";
      return;
    }
    outcome = "answer no longer available";
    if (!(await enabled()) || signal.aborted) return;
    const [open] = await allowed.list(signal, reply.threadId);
    if (!open || signal.aborted) return;
    const match = await completedReply(
      bb.sdk.threads.events.list,
      reply.threadId,
      signal,
      reply,
    );
    if (!match || signal.aborted) return;
    const online = await connected();
    if (signal.aborted) return;
    if (!online) {
      outcome = "skipped, tunnel disconnected";
      return;
    }
    outcome = "starting Dot";
    const previous = current;
    current = { reply, acceptedAt: Date.now() };
    try {
      const status = await launch(signal, reply, open.title);
      if (round.aborted) return;
      outcome = status;
      if (status === "requested" || status === "requested-without-message")
        return;
      bb.log.warn("Dot call skipped: " + status);
    } catch {
      if (!round.aborted) {
        outcome = "launch failed";
        bb.log.warn("Could not start the Dot voice call.");
      }
    }
    if (current?.reply === reply) current = previous;
  }

  bb.events.on("thread.idle", async ({ thread }) => {
    const round = session.signal;
    const signal = AbortSignal.any([round, AbortSignal.timeout(12_000)]);
    try {
      if (!(await enabled()) || round.aborted) return;
      const [source] = await allowed.list(signal, thread.id);
      if (signal.aborted) return;
      if (!source) {
        outcome = "skipped, thread outside access settings";
        return;
      }
      const result = await completedReply(
        bb.sdk.threads.events.list,
        thread.id,
        signal,
      );
      if (signal.aborted) return;
      if (!result) {
        outcome = "skipped, no completed reply";
        return;
      }
      const { reply } = result;
      const now = Date.now();
      if (
        now - reply.completedAt > maxEventAge ||
        reply.completedAt > now + 5000
      )
        return;
      for (const [key, at] of seen) if (now - at > lifetime) seen.delete(key);
      const key = JSON.stringify([reply.threadId, reply.turnId, reply.seq]);
      if (seen.has(key)) return;
      seen.set(key, now);
      pending = pending
        .then(() => show(reply, round))
        .catch(() => {
          if (!round.aborted) {
            outcome = "invitation failed";
            bb.log.warn("Could not show the incoming Dot call.");
          }
        });
    } catch {
      if (!round.aborted)
        bb.log.warn("Could not check the new reply for a Dot call.");
    }
  });
  return { recent, reset, settled: () => pending, status: () => outcome };
}
