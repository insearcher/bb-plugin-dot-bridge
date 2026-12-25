import { once } from "node:events";
import { cliCommand, defineCli, type BbPluginApi } from "@get-bb/plugin-sdk";
import { z } from "zod";
import { ensureClient, supported } from "./lib/client.ts";
import {
  ago,
  desk,
  granted,
  listed,
  maxThreads,
  titleOf,
  unlisted,
  validThreads,
} from "./lib/desk.ts";
import { mcp, type Call } from "./lib/mcp.ts";
import { tasks } from "./lib/tasks.ts";
import { runTunnel, tunnelState } from "./lib/tunnel.ts";

const kept = 20;
const route = "/mcp";

// BB shows the message and stops the service until the settings change.
const unconfigured = (message: string) =>
  Object.assign(new Error(message), { name: "NeedsConfigurationError" });

export default function plugin(bb: BbPluginApi) {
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
        "Titles, states and last reports of open threads go to OpenAI when Dot asks for them. “All except the list” opens your own top-level threads. Child threads and threads created by plugins stay closed.",
      options: [listed, unlisted],
      experimental_optionLabels: {
        [listed]: "Only the list",
        [unlisted]: "All except the list",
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
    sending: {
      type: "boolean",
      label: "Let Dot send tasks",
      description:
        "Dot sends a task to any thread open to it as soon as you ask. BB notifies you about every task.",
      default: false,
    },
  });
  const allowed = granted(bb.sdk.threads, () => settings.get());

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
    desk(bb.sdk.threads, allowed),
    tasks(bb, allowed, async () => (await settings.get()).sending, notify),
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
    if (
      next.tunnel !== previous.tunnel ||
      next.tunnelId !== previous.tunnelId ||
      next.apiKey !== previous.apiKey
    )
      changed.abort();
  });
  async function connect(signal: AbortSignal) {
    const { tunnel, tunnelId, apiKey } = await settings.get();
    if (!tunnel) {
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
        status: cliCommand({
          summary: "Tunnel state, open threads and recent calls with codes",
          async run(_input, ctx) {
            const rows = await allowed.list(
              ctx.signal ?? new AbortController().signal,
            );
            const recent = await calls();
            const { access, sending, tunnel } = await settings.get();
            return {
              exitCode: 0,
              stdout: [
                "Tunnel: " +
                  (tunnel
                    ? await tunnelState(bb.storage.experimental_directory())
                    : "off"),
                access === unlisted
                  ? "Open to Dot: all top-level threads except the list, " +
                    rows.length +
                    " now"
                  : "Open to Dot: " +
                    (rows.map(titleOf).join("; ") || "no threads"),
                "Tasks from calls: " + (sending ? "on" : "off"),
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
}
