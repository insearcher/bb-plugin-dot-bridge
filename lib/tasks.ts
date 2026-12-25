import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { Notice, titleOf, type Granted } from "./desk.ts";
import type { Reply } from "./last-report.ts";

export const maxTask = 4000;
const repeat = 10 * 60_000;
// "now" joins the work in progress, like a message typed by the owner.
export const moments = ["now", "after_current_work"] as const;
type When = (typeof moments)[number];

// Dot also reads mail and the web, so a task may carry someone else's words.
export const preface =
  "Passed on by ChatGPT Dot from a call with the owner. Names may be misheard. Ask the owner before anything irreversible.\n\n";

export function tasks(
  bb: Pick<BbPluginApi, "pluginId" | "sdk">,
  allowed: Granted,
  enabled: () => Promise<boolean>,
  notify: (threadId: string, title: string) => Promise<boolean>,
  recent?: () => Reply | undefined,
) {
  const attempts = new Map<string, number>();
  return {
    enabled,
    async send(
      name: string | undefined,
      task: string,
      when: When,
      signal: AbortSignal,
      liveReply?: Reply,
    ) {
      const text = task.trim();
      if (!text) throw new Notice("The task is empty.");
      const reply = liveReply ?? recent?.();
      const t = await allowed.find(name, signal, reply);
      if (signal.aborted || (!liveReply && recent?.() !== reply))
        throw new Notice(
          "The call changed. Confirm the recipient with the owner.",
        );
      // BB may throw after accepting a message, and a client may retry on its
      // own. The same words reach the same thread once.
      const now = Date.now();
      for (const [key, at] of attempts)
        if (now - at > repeat) attempts.delete(key);
      const key = t.id + "\n" + text;
      if (attempts.has(key))
        throw new Notice(
          "This task already went to " +
            titleOf(t) +
            " a few minutes ago. It was not sent again.",
        );
      attempts.set(key, now);
      let queued: boolean;
      try {
        const sent = await bb.sdk.threads.send({
          threadId: t.id,
          // Both modes start a turn when the agent is idle.
          mode: when === "now" ? "steer-if-active" : "queue-if-active",
          originPluginId: bb.pluginId,
          input: [
            {
              type: "text",
              mentions: [],
              text:
                (liveReply
                  ? "Confirmed by the owner in BB Voice. Ask before irreversible actions.\n\n"
                  : preface) + text,
            },
          ],
        });
        queued = sent.delivery === "queued";
      } catch {
        throw new Notice(
          "BB did not confirm the task, but it may have arrived. Do not send it again. Tell the owner to check the thread " +
            titleOf(t) +
            ".",
        );
      }
      const notified = await notify(t.id, titleOf(t));
      return (
        (queued
          ? "The task waits for the agent to finish its current work in "
          : "The task was sent to ") +
        titleOf(t) +
        "." +
        (notified ? "" : " The notification did not reach the owner.")
      );
    },
  };
}
export type Tasks = ReturnType<typeof tasks>;
