import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { titleOf, type Granted } from "./desk.ts";
import { completedReply, type Reply } from "./last-report.ts";

const cooldown = 60_000;
const lifetime = 10 * 60_000;

export function replyCalls(
  bb: BbPluginApi,
  allowed: Granted,
  enabled: () => Promise<boolean>,
  connected: () => Promise<boolean>,
  invite: (title: string, signal: AbortSignal) => Promise<boolean>,
  launch: (signal: AbortSignal) => Promise<string>,
) {
  let session = new AbortController();
  let current: Reply | undefined;
  let lastAttempt = 0;
  const seen = new Map<string, number>();
  const recent = () =>
    current && Date.now() - current.completedAt < lifetime
      ? current
      : undefined;

  function reset() {
    session.abort();
    session = new AbortController();
    current = undefined;
  }
  bb.onDispose(() => session.abort());
  bb.events.on("thread.idle", async ({ thread, lastAssistantText }) => {
    if (!lastAssistantText?.trim()) return;
    const round = session.signal;
    const signal = AbortSignal.any([round, AbortSignal.timeout(60_000)]);
    try {
      if (!(await enabled()) || round.aborted) return;
      const rows = await allowed.list(signal);
      const source = rows.find((row) => row.id === thread.id);
      if (!source || round.aborted) return;
      const result = await completedReply(
        bb.sdk.threads.events.list,
        thread.id,
        signal,
      );
      if (!result || signal.aborted) return;
      const { reply } = result;
      const now = Date.now();
      if (now - reply.completedAt > cooldown || reply.completedAt > now + 5000)
        return;
      for (const [key, at] of seen) if (now - at > cooldown) seen.delete(key);
      const key = JSON.stringify([reply.threadId, reply.turnId]);
      if (seen.has(key)) return;
      seen.set(key, now);
      if (now - lastAttempt < cooldown) return;
      if (!(await connected())) {
        if (!signal.aborted)
          bb.log.warn("Skipped Dot call because the tunnel is not connected.");
        return;
      }
      if (signal.aborted || Date.now() - lastAttempt < cooldown) return;
      lastAttempt = Date.now();
      if (!(await invite(titleOf(source), signal)) || signal.aborted) return;
      if (!(await enabled()) || signal.aborted) return;
      const open = await allowed.list(signal);
      if (!open.some((row) => row.id === reply.threadId) || signal.aborted)
        return;
      const match = await completedReply(
        bb.sdk.threads.events.list,
        reply.threadId,
        signal,
        reply,
      );
      if (!match || signal.aborted) return;
      if (!(await connected()) || signal.aborted) return;
      current = reply;
      try {
        const status = await launch(signal);
        if (status === "requested" || status === "active") return;
        if (!round.aborted) bb.log.warn("Dot call skipped: " + status);
      } catch {
        if (!round.aborted) bb.log.warn("Could not start the Dot voice call.");
      }
      if (current === reply) current = undefined;
    } catch {
      if (!round.aborted)
        bb.log.warn("Could not check the new reply for a Dot call.");
    }
  });
  return { recent, reset };
}
