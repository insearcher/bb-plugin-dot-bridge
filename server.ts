import { once } from "node:events";
import { cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { ensureClient, supported } from "./lib/client.ts";
import {
  ago,
  allVisible,
  desk,
  granted,
  invitationTitle,
  listed,
  maxReport,
  maxThreads,
  unlisted,
  validThreads,
} from "./lib/desk.ts";
import { mcp, type Call } from "./lib/mcp.ts";
import { tasks } from "./lib/tasks.ts";
import { runTunnel, tunnelState } from "./lib/tunnel.ts";
import { desktopCall } from "./lib/desktop-call.ts";
import { replyCalls } from "./lib/reply-calls.ts";
import { incomingCall } from "./lib/incoming-call.ts";
import { callSettings } from "./lib/call-settings.ts";
import { liveWindow } from "./lib/live-call.ts";
import { completedReply } from "./lib/last-report.ts";

const kept = 20;
const route = "/mcp";

// BB shows the message and stops the service until the settings change.
const unconfigured = (message: string) =>
  Object.assign(new Error(message), { name: "NeedsConfigurationError" });

export default function plugin(bb: BbPluginApi) {
  registerBridge(bb, { desktopCall, tunnelState, incomingCall, liveWindow });
}

export function registerBridge(
  bb: BbPluginApi,
  desktop: {
    desktopCall: typeof desktopCall;
    incomingCall: typeof incomingCall;
    liveWindow?: typeof liveWindow;
    tunnelState: typeof tunnelState;
  },
) {
  const settings = bb.settings.define({
    apiKey: {
      type: "string",
      secret: true,
      label: "OpenAI API key",
      description:
        "Needs only the Tunnels permissions Read and Use. Create it at platform.openai.com/settings/organization/api-keys.",
    },
    tunnelId: {
      type: "string",
      label: "Tunnel ID",
      description:
        "Starts with tunnel_. Create a tunnel at platform.openai.com/settings/organization/tunnels.",
      experimental_schema: z
        .string()
        .regex(/^(tunnel_[a-z0-9_]+)?$/, "A tunnel ID starts with tunnel_."),
      default: "",
    },
    tunnel: {
      type: "boolean",
      label: "Connect to OpenAI",
      description: "Turn this off to cut Dot off from BB at once.",
      default: true,
    },
    access: {
      type: "select",
      label: "Threads open to Dot",
      description:
        "Dot can read titles, states and reports of open threads and send tasks if enabled. All visible threads includes Project Folders, other plugins and child threads. Both exclusion modes skip hidden and archived threads.",
      options: [listed, unlisted, allVisible],
      experimental_optionLabels: {
        [listed]: "Only the list",
        [unlisted]: "Personal top-level threads except the list",
        [allVisible]: "All visible threads except the list",
      },
      default: listed,
    },
    threads: {
      type: "string",
      label: "Thread list",
      description: "Thread ids (thr_…) separated by spaces or new lines.",
      experimental_multiline: true,
      experimental_schema: z
        .string()
        .refine(
          validThreads,
          "Use ids like thr_…, at most " + maxThreads + " of them.",
        ),
      default: "",
    },
    callOnReply: {
      type: "boolean",
      label: "Incoming Dot calls on new replies (Windows)",
      description:
        "Show a call window for completed replies. The default opens ChatGPT Dot on answer. The optional BB Voice window connects directly to GPT-Live. Both modes use the selected threads.",
      default: false,
    },
    standaloneVoice: {
      type: "boolean",
      label: "Use standalone BB Voice (GPT-Live)",
      description:
        "Optional Windows client for incoming calls. Keeps ChatGPT closed. Uses separate paid API access. Answering shares this reply and enables the microphone. Turn off to return to Dot.",
      default: false,
    },
    liveApiKey: {
      type: "string",
      secret: true,
      label: "GPT-Live API key",
      description:
        "For BB Voice only. Use an OpenAI project key with Live API write access. The Tunnels key stays separate.",
    },
    sending: {
      type: "boolean",
      label: "Let Dot send tasks",
      description:
        "Dot sends tasks when asked. In BB Voice, review and confirm the text before sending it to the calling thread.",
      default: false,
    },
  });
  bb.rpc.register(callSettings, {
    getCalls: async () => (await settings.get()).callOnReply,
    setCalls: async (value) =>
      (await settings.experimental_set({ callOnReply: value })).callOnReply,
  });
  const allowed = granted(bb.sdk.threads, () => settings.get());
  const liveTasks = tasks(
    bb,
    allowed,
    async () => (await settings.get()).sending,
    notify,
  );
  const voice = replyCalls(
    bb,
    allowed,
    async () => {
      const s = await settings.get();
      return (
        s.callOnReply &&
        (s.standaloneVoice || (s.tunnel && !!s.apiKey && !!s.tunnelId))
      );
    },
    async () =>
      (await desktop.tunnelState(bb.storage.experimental_directory())) ===
      "connected to OpenAI",
    desktop.incomingCall,
    (signal, reply, title) => desktop.desktopCall(true, signal, reply, title),
    async (source, reply, signal, status) => {
      const config = await settings.get();
      if (!config.standaloneVoice) return;
      if (!config.callOnReply || signal.aborted) return "cancelled";
      if (!desktop.liveWindow || process.platform !== "win32")
        return "BB Voice requires Windows";
      const context = async (check: AbortSignal) => {
        const s = await settings.get();
        if (
          !s.standaloneVoice ||
          !s.callOnReply ||
          !s.liveApiKey?.trim() ||
          check.aborted
        )
          return;
        const [thread] = await allowed.list(check, reply.threadId);
        if (!thread || check.aborted) return;
        const result = await completedReply(
          bb.sdk.threads.events.list,
          thread.id,
          check,
          reply,
        );
        if (!result || check.aborted) return;
        return {
          topic: thread.title?.trim().slice(0, 200) || "",
          report: result.report.text.slice(0, maxReport),
          sending: s.sending,
        };
      };
      status("BB Voice ringing");
      return desktop.liveWindow(
        {
          title: invitationTitle(source),
          threadId: source.id,
          key: config.liveApiKey?.trim(),
          status,
          accept: context,
          send: async (text, check) => {
            if (!(await context(check))?.sending || check.aborted) return false;
            await liveTasks.send(reply.threadId, text, "now", check, reply);
            return true;
          },
        },
        signal,
      );
    },
  );

  // The only trace that does not depend on what Dot tells the owner. It carries
  // the thread title, and a click opens the thread with the whole text.
  async function notify(threadId: string, title: string) {
    try {
      const { channels } = await bb.sdk.plugins.callRpc({
        pluginId: "push-notifications",
        method: "notifications.send",
        input: { title: "Dot sent a task", body: title, threadId },
        outputSchema: z.object({ channels: z.array(z.string()) }),
        signal: AbortSignal.timeout(5000),
      });
      return channels.length > 0;
    } catch {
      bb.log.warn("The notification about a task was not sent");
      return false;
    }
  }

  // Only the time, the tool and the code. Report texts are never stored here.
  let writing: Promise<void> = Promise.resolve();
  const calls = async () => (await bb.storage.kv.get<Call[]>("calls")) ?? [];
  function record(call: Call) {
    const next = writing.then(async () =>
      bb.storage.kv.set("calls", [call, ...(await calls())].slice(0, kept)),
    );
    writing = next.catch(() => {});
    return next;
  }
  const handler = mcp(
    desk(bb.sdk.threads, allowed, voice.recent),
    tasks(
      bb,
      allowed,
      async () => (await settings.get()).sending,
      notify,
      voice.recent,
    ),
    record,
    // An error text may quote a thread, so only its name is logged.
    (error) =>
      bb.log.warn(
        "A request from Dot failed: " +
          (error instanceof Error ? error.name : "unknown error"),
      ),
  );

  // The tunnel client started below is the only holder of the plugin token.
  bb.http.route("POST", route, (c) => handler.fetch(c.req.raw), {
    auth: "token",
  });
  for (const method of ["GET", "DELETE"])
    bb.http.route(
      method,
      route,
      () => new Response(null, { status: 405, headers: { Allow: "POST" } }),
      { auth: "token" },
    );

  let changed = new AbortController();
  settings.onChange((next, previous) => {
    if (next.callOnReply !== previous.callOnReply)
      bb.rpc.experimental_invalidate(["calls-enabled"]);
    const reconnect =
      next.tunnel !== previous.tunnel ||
      next.tunnelId !== previous.tunnelId ||
      next.apiKey !== previous.apiKey;
    if (
      reconnect ||
      next.standaloneVoice !== previous.standaloneVoice ||
      next.liveApiKey !== previous.liveApiKey ||
      (next.standaloneVoice && next.sending !== previous.sending) ||
      next.callOnReply !== previous.callOnReply ||
      next.threads !== previous.threads ||
      next.access !== previous.access
    )
      voice.reset();
    if (
      reconnect ||
      (next.standaloneVoice !== previous.standaloneVoice &&
        (!next.tunnelId || !next.apiKey))
    )
      changed.abort();
  });
  async function connect(signal: AbortSignal) {
    const { tunnel, tunnelId, apiKey, standaloneVoice } = await settings.get();
    if (!tunnel || (standaloneVoice && (!apiKey || !tunnelId))) {
      if (!signal.aborted) await once(signal, "abort");
      return;
    }
    const build = supported();
    if (!build)
      throw unconfigured(
        "Dot Bridge runs on Windows, macOS and Linux with x64 or arm64.",
      );
    if (!apiKey || !tunnelId)
      throw unconfigured("Add the OpenAI API key and the tunnel ID.");
    const folder = bb.storage.experimental_directory();
    const [client, { token }] = await Promise.all([
      ensureClient(folder, build, signal),
      bb.sdk.plugins.token({ pluginId: bb.pluginId }),
    ]);
    await runTunnel(
      {
        client,
        folder,
        server:
          bb.server.loopbackBaseUrl +
          "/api/v1/plugins/" +
          bb.pluginId +
          "/http" +
          route,
        token,
        apiKey,
        tunnelId,
      },
      (text) => bb.log.warn("Tunnel: " + text),
      signal,
    );
  }
  bb.background.service("tunnel", {
    async start(signal) {
      while (!signal.aborted) {
        // A changed setting ends this round, the next one reads it again.
        changed = new AbortController();
        const round = AbortSignal.any([signal, changed.signal]);
        try {
          await connect(round);
        } catch (error) {
          if (!round.aborted) throw error;
        }
      }
    },
  });

  bb.cli.register(
    defineCli({
      name: "dot-bridge",
      summary: "What ChatGPT Dot can see in BB",
      commands: {
        "check-live": cliCommand({
          summary:
            "Preview BB Voice offline without API usage, microphone access or sending tasks",
          async run(_input, ctx) {
            if (process.platform !== "win32" || !desktop.liveWindow)
              return { exitCode: 1, stderr: "BB Voice requires Windows.\n" };
            try {
              await desktop.liveWindow(
                {
                  title: "Сборка BB Pets для Windows",
                  threadId: "demo",
                  preview: true,
                },
                ctx.signal ?? new AbortController().signal,
              );
              return { exitCode: 0, stdout: "Offline preview closed.\n" };
            } catch {
              return {
                exitCode: 1,
                stderr:
                  "BB Voice could not start. Check the Windows build and WebView2 runtime.\n",
              };
            }
          },
        }),
        "check-invite": cliCommand({
          summary:
            "Preview the incoming call window and ringtone without opening Dot or using the microphone",
          async run(_input, ctx) {
            if (process.platform !== "win32")
              return {
                exitCode: 1,
                stderr: "The call window requires Windows.\n",
              };
            const accepted = await desktop.incomingCall(
              "Проверка окна · без звонка",
              ctx.signal ?? new AbortController().signal,
            );
            return {
              exitCode: 0,
              stdout:
                "Preview " +
                (accepted ? "answered" : "dismissed") +
                ". Dot was not opened.\n",
            };
          },
        }),
        "check-call": cliCommand({
          summary:
            "Open Dot and check the voice call button without starting a call",
          async run(_input, ctx) {
            try {
              const status = await desktop.desktopCall(
                false,
                ctx.signal ?? new AbortController().signal,
              );
              return {
                exitCode: status === "ready" ? 0 : 1,
                stdout: "Dot voice button: " + status + "\n",
              };
            } catch {
              return {
                exitCode: 1,
                stderr: "Could not check the Dot voice button.\n",
              };
            }
          },
        }),
        status: cliCommand({
          summary: "Tunnel state, thread access and recent calls with codes",
          async run() {
            const recent = await calls();
            const reply = voice.recent();
            const {
              access,
              sending,
              tunnel,
              callOnReply,
              standaloneVoice,
              liveApiKey,
            } = await settings.get();
            return {
              exitCode: 0,
              stdout: [
                "Tunnel: " +
                  (tunnel
                    ? await tunnelState(bb.storage.experimental_directory())
                    : "off"),
                "Thread access: " + access,
                ...(reply ? ["Call thread: " + reply.threadId] : []),
                "Tasks from calls: " + (sending ? "on" : "off"),
                "Incoming Dot calls: " + (callOnReply ? "on" : "off"),
                "Voice client: " +
                  (standaloneVoice ? "BB Voice (GPT-Live)" : "ChatGPT Dot"),
                ...(standaloneVoice
                  ? [
                      "GPT-Live key: " +
                        (liveApiKey?.trim() ? "configured" : "missing"),
                    ]
                  : []),
                ...(callOnReply ? ["Last invitation: " + voice.status()] : []),
                recent.length ? "Recent calls:" : "No calls yet.",
                ...recent.map(
                  (c) =>
                    "- " +
                    ago(c.at) +
                    " · " +
                    c.tool +
                    " · code " +
                    c.code +
                    (c.ok ? "" : c.refused ? " · refused" : " · failed"),
                ),
              ].join("\n"),
            };
          },
        }),
      },
    }),
  );
  return voice;
}
