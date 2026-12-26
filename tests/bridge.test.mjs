import test from "node:test";
import assert from "node:assert/strict";
import { createFakePluginHost } from "@get-bb/plugin-sdk/testing";
import { createHash } from "node:crypto";
import {
  access,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import { deflateRawSync } from "node:zlib";
import plugin, { registerBridge } from "../server.ts";
import { ago, validThreads, maxReport } from "../lib/desk.ts";
import { clientPath, ensureClient, unzip } from "../lib/client.ts";
import { preface } from "../lib/tasks.ts";
import { lastReport } from "../lib/last-report.ts";
import { tunnelState } from "../lib/tunnel.ts";
import { callMessage } from "../lib/desktop-call.ts";

const windows = process.platform === "win32";

const now = Date.now();
const row = (id, title, other = {}) => ({
  id,
  title,
  titleFallback: "PRIVATE fallback",
  archivedAt: null,
  deletedAt: null,
  hasPendingInteraction: false,
  queuedWork: "none",
  visibility: "visible",
  parentThreadId: null,
  lifecycleOwnerThreadId: null,
  originPluginId: null,
  runtime: { displayStatus: "idle", failure: null },
  statusChangedAt: now - 2 * 3_600_000,
  updatedAt: now,
  ...other,
});
const producer = row("thr_one", "Studio · Producer");
const other = row("thr_two", "Studio · Editor", {
  hasPendingInteraction: true,
});
const secret = row("thr_secret", "Finance");

const turn = (n) => ({ kind: "turn", turnId: "t" + n });
const message = (seq, n, text, parentToolCallId = null) => ({
  threadId: "thr_one",
  seq,
  scope: turn(n),
  type: "item/completed",
  createdAt: now,
  data: { item: { type: "agentMessage", text, parentToolCallId } },
});
const started = (seq, n) => ({
  threadId: "thr_one",
  seq,
  scope: turn(n),
  type: "turn/started",
  createdAt: now,
  data: {},
});
const ended = (seq, n, status = "completed", at = now - 3_600_000) => ({
  threadId: "thr_one",
  seq,
  scope: turn(n),
  type: "turn/completed",
  createdAt: at,
  data: { status },
});
// Same paging rules as BB. Newest first, below `beforeSeq`.
const reader = (events) => async (q) =>
  events
    .filter(
      (e) =>
        e.threadId === q.threadId &&
        q.types.includes(e.type) &&
        (!q.beforeSeq || e.seq < q.beforeSeq),
    )
    .sort((a, b) => b.seq - a.seq)
    .slice(0, q.limit);

const history = [
  started(1, 1),
  message(2, 1, "Done. The video is cut."),
  ended(3, 1),
  started(4, 2),
  ended(5, 2),
];

function setup(
  t,
  {
    access = "listed",
    threads = "thr_one",
    sending = false,
    events = history,
    push,
    ...sdk
  } = {},
) {
  const h = createFakePluginHost({
    pluginId: "dot-bridge",
    settings: { access, threads, sending },
    sdk: {
      plugins: { callRpc: push ?? (async () => ({ channels: ["mobile"] })) },
      threads: {
        // Returns more than asked for. The plugin must filter by itself.
        list: async () => [producer, other, secret],
        events: { list: reader(events) },
        ...sdk,
      },
    },
  });
  t.after(() => h.harness.lifecycle.dispose());
  plugin(h.bb);
  return h.harness;
}
let id = 0;
async function rpc(h, method, params, headers = {}) {
  const res = await h.behavior.fetchHttp("POST", "/mcp", {
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
  });
  const body = await res.text();
  const json = body.startsWith("{")
    ? body
    : body
        .split("\n")
        .filter((l) => l.startsWith("data:"))
        .at(-1)
        ?.slice(5);
  return { status: res.status, ...(json ? JSON.parse(json) : {}) };
}
async function call(h, name, args = {}) {
  const { result } = await rpc(h, "tools/call", { name, arguments: args });
  return { error: !!result.isError, text: result.content[0].text };
}

function voiceHost(t, options = {}) {
  const events = [
    started(1, 1),
    message(2, 1, "First reply"),
    ended(3, 1, "completed", Date.now()),
  ];
  const launches = [];
  const invitations = [];
  const notices = [];
  const reads = [];
  const sent = [];
  const rows = [producer, other, secret];
  const { bb, harness } = createFakePluginHost({
    pluginId: "dot-bridge",
    settings: {
      apiKey: "sk-test",
      tunnelId: "tunnel_test",
      threads: "thr_one thr_two",
      ...options.settings,
    },
    sdk: {
      threads: {
        list: async (request) => {
          reads.push(request.threadIds);
          return rows;
        },
        events: { list: reader(events) },
        send: async (request) => {
          sent.push(request.threadId);
          return { delivery: "sent" };
        },
      },
      plugins: { callRpc: async () => ({ channels: ["desktop"] }) },
    },
  });
  t.after(() => harness.lifecycle.dispose());
  const voice = registerBridge(bb, {
    tunnelState: async () => options.state ?? "connected to OpenAI",
    liveWindow: options.liveWindow,
    incomingCall: async (title, signal) => {
      invitations.push(title);
      return options.invite ? options.invite(signal) : true;
    },
    desktopCall: async (dial, signal, reply, title) => {
      launches.push(dial);
      if (dial && reply) notices.push(callMessage(reply, title));
      if (options.launch) return options.launch(signal);
      return dial ? "requested" : "ready";
    },
  });
  async function emit(thread = producer, lastAssistantText = "First reply") {
    const { errors } = await harness.behavior.emitThreadEvent("thread.idle", {
      thread,
      lastAssistantText,
    });
    assert.deepEqual(errors, []);
  }
  async function idle(...args) {
    await emit(...args);
    await voice.settled();
  }
  return {
    harness,
    events,
    rows,
    launches,
    invitations,
    idle,
    emit,
    voice,
    notices,
    reads,
    sent,
  };
}

test("the separate client is opt-in and does not change Dot by default", async (t) => {
  const h = voiceHost(t, {
    settings: { callOnReply: true, liveApiKey: "sk-live-only" },
    liveWindow: async () => assert.fail("unexpected separate window"),
  });
  await h.idle();
  assert.deepEqual(h.launches, [true]);
  const result = await h.harness.behavior.runCli(["status"]);
  assert.match(result.stdout, /Voice client: ChatGPT Dot/);
  assert.doesNotMatch(result.stdout, /sk-live-only/);
});

test(
  "BB Voice works without a tunnel and rechecks the exact reply for pickup and tasks",
  { skip: !windows },
  async (t) => {
    const h = voiceHost(t, {
      settings: {
        callOnReply: true,
        standaloneVoice: true,
        liveApiKey: "sk-live-only",
        apiKey: "",
        tunnelId: "",
        tunnel: false,
        sending: true,
      },
      state: "not running",
      liveWindow: async (options, signal) => {
        assert.equal(options.key, "sk-live-only");
        assert.equal(options.threadId, producer.id);
        assert.equal(options.title, producer.title);
        h.events.push(
          started(4, 2),
          message(5, 2, "Later reply"),
          ended(6, 2, "completed", Date.now()),
        );
        const context = await options.accept(signal);
        assert.deepEqual(context, {
          topic: producer.title,
          report: "First reply",
          sending: true,
        });
        assert.equal(await options.send("Clarify", signal), true);
        h.rows.shift();
        assert.equal(await options.accept(signal), undefined);
        assert.equal(await options.send("Should not go", signal), false);
        return "call ended";
      },
    });
    await h.idle();
    assert.equal(h.voice.status(), "call ended");
    assert.deepEqual(h.sent, [producer.id]);
    assert.deepEqual(h.invitations, []);
    assert.deepEqual(h.launches, []);
    assert.equal(h.voice.recent(), undefined);
    const result = await h.harness.behavior.runCli(["status"]);
    assert.match(result.stdout, /Voice client: BB Voice/);
    assert.doesNotMatch(result.stdout, /sk-live-only/);
  },
);

test(
  "BB Voice does not reuse the tunnel secret or silently switch back to Dot",
  { skip: !windows },
  async (t) => {
    let shown = 0;
    const h = voiceHost(t, {
      settings: { callOnReply: true, standaloneVoice: true },
      liveWindow: async (options, signal) => {
        shown++;
        assert.ok(!options.key);
        assert.equal(await options.accept(signal), undefined);
        return "missing";
      },
    });
    await h.idle();
    assert.equal(shown, 1);
    assert.deepEqual(h.launches, []);
    assert.match(
      (await h.harness.behavior.runCli(["status"])).stdout,
      /GPT-Live key: missing/,
    );
  },
);

test(
  "switching the voice provider cancels the independent window",
  { skip: !windows },
  async (t) => {
    const opened = Promise.withResolvers();
    const h = voiceHost(t, {
      settings: {
        callOnReply: true,
        standaloneVoice: true,
        liveApiKey: "sk-live",
      },
      liveWindow: async (options, signal) => {
        opened.resolve(signal);
        await once(signal, "abort");
        return "dismissed";
      },
    });
    const wait = h.idle();
    const signal = await opened.promise;
    await h.harness.behavior.setSettings({ standaloneVoice: false });
    await wait;
    assert.equal(signal.aborted, true);
    assert.equal(h.voice.status(), "waiting for a reply");
  },
);

test("all visible threads can ring on completion, including project folders and children", async (t) => {
  for (const fields of [
    { originPluginId: "project-folders" },
    {
      originPluginId: "graph-studio",
      parentThreadId: "thr_parent",
      lifecycleOwnerThreadId: "thr_manager",
    },
    { originPluginId: "some-plugin" },
    { parentThreadId: "thr_parent" },
  ]) {
    const h = voiceHost(t, {
      settings: {
        callOnReply: true,
        access: "all-visible-except-listed",
        threads: "",
      },
    });
    h.rows[0] = { ...producer, ...fields };
    await h.idle(h.rows[0], null);
    assert.deepEqual(h.invitations, [producer.title]);
    assert.deepEqual(h.launches, [true]);
    assert.match((await call(h.harness, "bb_report")).text, /First reply/);
    assert.match(
      (await call(h.harness, "bb_report", { thread: producer.id })).text,
      /First reply/,
    );
  }
});

test("all visible keeps exclusions, hidden, deleted and archived threads closed", async (t) => {
  for (const [fields, threads] of [
    [{ visibility: "hidden" }, ""],
    [{ deletedAt: Date.now() }, ""],
    [{ archivedAt: Date.now() }, ""],
    [{}, producer.id],
  ]) {
    const h = voiceHost(t, {
      settings: {
        callOnReply: true,
        access: "all-visible-except-listed",
        threads,
      },
    });
    h.rows[0] = { ...producer, originPluginId: "project-folders", ...fields };
    await h.idle(h.rows[0]);
    assert.deepEqual(h.invitations, []);
    assert.equal(
      (await call(h.harness, "bb_report", { thread: producer.id })).error,
      true,
    );
  }
});

test("nearby completions get separate windows, with duplicate events suppressed", async (t) => {
  const waiting = Promise.withResolvers();
  const answer = Promise.withResolvers();
  const h = voiceHost(t, {
    settings: { callOnReply: true },
    invite: async () => {
      if (h.invitations.length === 1) {
        waiting.resolve();
        return answer.promise;
      }
      return true;
    },
  });
  h.events.push(...h.events.map((e) => ({ ...e, threadId: other.id })));
  await h.emit();
  await waiting.promise;
  await h.emit(other);
  await h.emit(other);
  assert.deepEqual(h.invitations, [producer.title]);
  answer.resolve(false);
  await h.voice.settled();
  assert.deepEqual(h.invitations, [producer.title, other.title]);
  assert.deepEqual(h.launches, [true]);
  assert.match((await call(h.harness, "bb_report")).text, /Editor/);
});

test(
  "the test invitation never starts a voice call",
  { skip: !windows },
  async (t) => {
    const h = voiceHost(t);
    const preview = await h.harness.behavior.runCli(["check-invite"]);
    assert.equal(preview.exitCode, 0);
    assert.equal(h.invitations.length, 1);
    assert.deepEqual(h.launches, []);
  },
);

test("voice calls require opt-in and a connected tunnel, the CLI only inspects the button", async (t) => {
  const h = voiceHost(t);
  await h.idle();
  assert.deepEqual(h.invitations, []);
  assert.deepEqual(h.launches, []);
  const check = await h.harness.behavior.runCli(["check-call"]);
  assert.equal(check.exitCode, 0);
  assert.match(check.stdout, /ready/);
  assert.deepEqual(h.launches, [false]);
  for (const options of [
    { settings: { tunnel: false } },
    { settings: { apiKey: "" } },
    { state: "connecting" },
  ]) {
    const x = voiceHost(t, {
      ...options,
      settings: { callOnReply: true, ...options.settings },
    });
    await x.idle();
    assert.deepEqual(x.invitations, []);
    assert.deepEqual(x.launches, []);
  }
});

test("the BB footer switch shares the plugin setting and cancels an unanswered call", async (t) => {
  const waiting = Promise.withResolvers();
  const h = voiceHost(t, {
    invite: async (signal) => {
      waiting.resolve(signal);
      await once(signal, "abort");
      return true;
    },
  });
  const ui = h.harness.behavior;
  assert.equal(await ui.callRpc("getCalls", null), false);
  assert.equal(await ui.callRpc("setCalls", true), true);
  assert.match((await ui.runCli(["status"])).stdout, /Incoming Dot calls: on/);
  const event = h.idle();
  const signal = await waiting.promise;
  assert.deepEqual(h.invitations, [producer.title]);
  assert.deepEqual(h.launches, []);
  assert.equal((await call(h.harness, "bb_report")).error, true);
  assert.equal(await ui.callRpc("setCalls", false), false);
  await event;
  assert.equal(signal.aborted, true);
  await h.idle();
  assert.deepEqual(h.invitations, [producer.title]);
  assert.deepEqual(h.launches, []);
  await ui.setSettings({ callOnReply: true });
  assert.equal(await ui.callRpc("getCalls", null), true);
});

test("declining or closing the popup never opens Dot or selects a report", async (t) => {
  const h = voiceHost(t, {
    settings: { callOnReply: true },
    invite: async () => false,
  });
  await h.idle();
  await h.idle();
  assert.deepEqual(h.invitations, [producer.title]);
  assert.deepEqual(h.launches, []);
  assert.deepEqual(h.notices, []);
  assert.equal((await call(h.harness, "bb_report")).error, true);
});

test("the call notice identifies the completed thread and every read stays on its exact answer", async (t) => {
  const h = voiceHost(t, { settings: { callOnReply: true, sending: true } });
  await h.idle();
  assert.equal(h.notices.length, 1);
  assert.match(h.notices[0], /Producer.*thr_one#3.*bb_report/);
  assert.doesNotMatch(h.notices[0], /First reply|Editor|Finance|PRIVATE/);
  h.events.push(
    started(4, 2),
    message(5, 2, "Later reply"),
    ended(6, 2, "completed", Date.now()),
  );
  for (const [tool, params] of [
    ["bb_overview", {}],
    ["bb_report", {}],
    ["bb_thread", {}],
    ["bb_report", { thread: "thr_one" }],
    ["bb_thread", { thread: "thr_two" }],
  ]) {
    const result = await call(h.harness, tool, params);
    assert.equal(result.error, false);
    assert.match(result.text, /Producer.*thr_one.*First reply/s);
    assert.doesNotMatch(
      result.text,
      /Later reply|Editor|Finance|PRIVATE|Agents working|Threads open to Dot|Listing/,
    );
  }
  const refused = await call(h.harness, "bb_task_send", {
    thread: other.id,
    text: "Other task",
  });
  assert.equal(refused.error, true);
  assert.deepEqual(h.sent, []);
  assert.equal(
    (await call(h.harness, "bb_task_send", { text: "Continue" })).error,
    false,
  );
  assert.deepEqual(h.sent, [producer.id]);
  assert.ok(
    h.reads.every((ids) => ids?.length === 1 && ids[0] === producer.id),
  );
  const status = await h.harness.behavior.runCli(["status"]);
  assert.match(status.stdout, /Call thread: thr_one/);
  assert.doesNotMatch(
    status.stdout,
    /Editor|First reply|threads except the list,|Open to Dot/,
  );
});

test("an untitled thread uses the BB label only in its local window", async (t) => {
  const h = voiceHost(t, {
    settings: { callOnReply: true },
    launch: async () => "requested-without-message",
  });
  h.rows[0] = { ...producer, title: null };
  await h.idle();
  assert.deepEqual(h.invitations, ["PRIVATE fallback"]);
  assert.doesNotMatch(h.notices[0], /PRIVATE|First reply/);
  const report = await call(h.harness, "bb_overview");
  assert.match(report.text, /thr_one.*First reply/s);
  assert.doesNotMatch(report.text, /PRIVATE|Editor/);
});

test("another invitation cannot retarget an ongoing voice call", async (t) => {
  const h = voiceHost(t, {
    settings: { callOnReply: true },
    launch: async () => (h.launches.length === 1 ? "requested" : "active"),
  });
  await h.idle();
  h.events.push(...h.events.map((e) => ({ ...e, threadId: other.id })));
  await h.idle(other);
  const report = await call(h.harness, "bb_report");
  assert.match(report.text, /Producer.*First reply/s);
  assert.doesNotMatch(report.text, /Editor/);
});

test("answering rechecks thread access, exact reply and tunnel state", async (t) => {
  for (const change of ["access", "history", "tunnel"]) {
    const options = {
      settings: { callOnReply: true },
      invite: async () => {
        if (change === "access") h.rows.shift();
        if (change === "history") h.events.splice(0);
        if (change === "tunnel") options.state = "not running";
        return true;
      },
    };
    const h = voiceHost(t, options);
    await h.idle();
    assert.deepEqual(h.invitations, [producer.title]);
    assert.deepEqual(h.launches, []);
  }
});

test("a call pins the specific reply across other turns and checks current thread access", async (t) => {
  const h = voiceHost(t, {
    settings: { callOnReply: true },
    invite: async () => h.invitations.length === 1,
  });
  await Promise.all([h.idle(), h.idle()]);
  assert.deepEqual(h.invitations, [producer.title]);
  assert.deepEqual(h.launches, [true]);
  h.events.push(
    started(4, 2),
    message(5, 2, "Later reply"),
    ended(6, 2, "completed", Date.now()),
  );
  await h.idle(producer, "Later reply");
  assert.deepEqual(h.invitations, [producer.title, producer.title]);
  assert.deepEqual(h.launches, [true]);
  const pinned = await call(h.harness, "bb_report");
  assert.match(pinned.text, /First reply/);
  assert.doesNotMatch(pinned.text, /Later reply/);
  assert.match(
    (await call(h.harness, "bb_report", { thread: "thr_one" })).text,
    /First reply/,
  );
  h.rows.shift();
  const closed = await call(h.harness, "bb_report");
  assert.equal(closed.error, true);
  assert.doesNotMatch(closed.text, /First reply|Later reply/);
  assert.doesNotMatch(
    JSON.stringify(h.harness.inspection.logEntries),
    /First reply|Later reply/,
  );
});

test("rewritten history cannot substitute another reply for a call", async (t) => {
  const h = voiceHost(t, { settings: { callOnReply: true } });
  await h.idle();
  h.events.splice(
    0,
    3,
    started(1, 2),
    message(2, 2, "Replacement"),
    ended(3, 2, "completed", Date.now()),
  );
  const result = await call(h.harness, "bb_report");
  assert.equal(result.error, true);
  assert.doesNotMatch(result.text, /Replacement/);
});

test("the call reference expires and later replies can request new calls", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const h = voiceHost(t, { settings: { callOnReply: true } });
  await h.idle();
  t.mock.timers.tick(600_001);
  assert.equal((await call(h.harness, "bb_report")).error, true);
  h.events.push(
    started(4, 2),
    message(5, 2, "New reply"),
    ended(6, 2, "completed", Date.now()),
  );
  await h.idle(producer, "New reply");
  assert.deepEqual(h.launches, [true, true]);
  assert.match((await call(h.harness, "bb_report")).text, /New reply/);
});

test("no call for closed, silent, interrupted, old or nested replies", async (t) => {
  const h = voiceHost(t, { settings: { callOnReply: true } });
  h.events.push(...h.events.map((e) => ({ ...e, threadId: secret.id })));
  await h.idle(secret);
  h.events.push(started(4, 2), ended(5, 2, "completed", Date.now()));
  await h.idle(producer, null);
  h.events.push(
    started(6, 3),
    message(7, 3, "Nested", "tool"),
    ended(8, 3, "completed", Date.now()),
  );
  await h.idle();
  h.events.push(
    started(9, 4),
    message(10, 4, "Stopped"),
    ended(11, 4, "interrupted", Date.now()),
  );
  await h.idle();
  h.events.push(started(12, 5), message(13, 5, "Old"), ended(14, 5));
  await h.idle();
  assert.deepEqual(h.launches, []);
});

test("disabling calls cancels a pending launch and drops the reply reference", async (t) => {
  const started = Promise.withResolvers();
  const h = voiceHost(t, {
    settings: { callOnReply: true },
    launch: async (signal) => {
      started.resolve(signal);
      await once(signal, "abort");
      return "unavailable";
    },
  });
  const pending = h.idle();
  const signal = await started.promise;
  await h.harness.behavior.setSettings({ callOnReply: false });
  await pending;
  assert.equal(signal.aborted, true);
  assert.equal((await call(h.harness, "bb_report")).error, true);
});

test("a failed launch does not choose a thread for the next report", async (t) => {
  const h = voiceHost(t, {
    settings: { callOnReply: true },
    launch: async () => "unavailable",
  });
  await h.idle();
  assert.deepEqual(h.launches, [true]);
  assert.equal((await call(h.harness, "bb_report")).error, true);
});

test("a 2025 client connects and sees only the read-only tools", async (t) => {
  const h = setup(t);
  const { result } = await rpc(h, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  assert.equal(result.serverInfo.name, "bb-dot-bridge");
  const list = await rpc(h, "tools/list", {});
  assert.deepEqual(
    list.result.tools.map((x) => x.name),
    ["bb_overview", "bb_thread", "bb_report"],
  );
  for (const x of list.result.tools) {
    assert.equal(x.annotations.readOnlyHint, true);
    assert.equal(x.annotations.destructiveHint, false);
  }
});

test("every route requires the plugin token, streams are refused", async (t) => {
  const h = setup(t);
  const routes = h.inspection.registrations.httpRoutes;
  assert.equal(routes.length, 3);
  for (const r of routes) assert.equal(r.auth ?? r.opts?.auth, "token");
  assert.equal((await h.behavior.fetchHttp("GET", "/mcp")).status, 405);
});

test("the overview outside incoming calls lists allowed threads without totals", async (t) => {
  const { text, error } = await call(setup(t), "bb_overview");
  assert.equal(error, false);
  assert.doesNotMatch(text, /Agents working|Threads open to Dot|Listing/);
  assert.match(text, /Producer — idle/);
  assert.doesNotMatch(text, /Editor|Finance|PRIVATE/);
  assert.match(text, /Check code: \d{4}$/);
});

test("the report skips a silent turn and keeps the time of the real one", async (t) => {
  const { text } = await call(setup(t), "bb_report");
  assert.match(text, /Done\. The video is cut\./);
  assert.match(text, /finished 1 hour ago\. The agent worked again/);
  const fresh = await call(
    setup(t, { events: history.slice(0, 3) }),
    "bb_report",
  );
  assert.doesNotMatch(fresh.text, /worked again/);
});

test("commentary, nested agents and unfinished turns are not reports", async () => {
  const read = reader([
    started(1, 1),
    message(2, 1, "Reading files"),
    message(3, 1, "Summary"),
    message(4, 1, "nested agent", "tool"),
    ended(5, 1),
    started(6, 2),
    message(7, 2, "Interrupted turn"),
    ended(8, 2, "interrupted"),
    started(9, 3),
    message(10, 3, "Still working"),
  ]);
  const signal = new AbortController().signal;
  const report = await lastReport(read, "thr_one", signal);
  assert.equal(report.text, "Summary");
  assert.equal(report.later, true);
  assert.equal(await lastReport(read, "thr_none", signal), undefined);
});

test("a long report is cut and says so", async (t) => {
  const h = setup(t, {
    events: [started(1, 1), message(2, 1, "z".repeat(9000)), ended(3, 1)],
  });
  const { text } = await call(h, "bb_report");
  assert.match(text, /Only the beginning follows/);
  assert.equal(text.match(/z+…/)[0].length, maxReport + 1);
});

test("a closed thread cannot be reached by name or id", async (t) => {
  const h = setup(t);
  for (const thread of ["Finance", "thr_secret", "Editor"])
    for (const tool of ["bb_thread", "bb_report"]) {
      const { error, text } = await call(h, tool, { thread });
      assert.equal(error, true);
      assert.match(text, /No such thread is open/);
      assert.doesNotMatch(text, /Finance|Editor/);
    }
});

test("part of a title finds a thread, an ambiguous one asks", async (t) => {
  const h = setup(t, { threads: "thr_one\nthr_two" });
  const one = await call(h, "bb_thread", { thread: "editor" });
  assert.match(one.text, /Editor — waiting for the owner.*2 hours ago/);
  const many = await call(h, "bb_thread", { thread: "studio" });
  assert.equal(many.error, true);
  assert.match(many.text, /Several.*Producer .*Editor /s);
});

test("an inflected name finds the thread, an unknown one is a refusal", async (t) => {
  const h = setup(t, {
    list: async () => [{ ...producer, title: "Кино · Редактор" }],
  });
  for (const thread of ["редактору", "Редактора Кино"])
    assert.match((await call(h, "bb_report", { thread })).text, /video is cut/);
  assert.equal((await call(h, "bb_report", { thread: "Doctor" })).error, true);
  const { stdout } = await h.behavior.runCli(["status"]);
  assert.equal(stdout.match(/refused/g).length, 1);
  assert.doesNotMatch(stdout, /failed/);
});

// Same paging as BB. Hides nothing, so the plugin has to filter by itself.
const paged =
  (rows) =>
  async ({ threadIds, offset = 0, limit }) =>
    rows
      .filter((r) => !threadIds || threadIds.includes(r.id))
      .slice(offset, offset + limit);

test("all threads means the owner's own conversations, minus the list", async (t) => {
  const many = Array.from({ length: 230 }, (_, n) =>
    row("thr_n" + n, "Task " + n, { updatedAt: now - (n + 1) * 60_000 }),
  );
  const foreign = [
    row("thr_child", "Foreign 1", { parentThreadId: "thr_one" }),
    row("thr_group", "Foreign 2", { originPluginId: "kabanchik" }),
    row("thr_hidden", "Foreign 3", { visibility: "hidden" }),
    row("thr_owned", "Foreign 4", { lifecycleOwnerThreadId: "thr_one" }),
    row("thr_old", "Foreign 5", { archivedAt: now }),
  ];
  const h = setup(t, {
    access: "all-except-listed",
    threads: "thr_secret",
    list: paged([...foreign, ...many, other, producer, secret]),
  });
  const { text } = await call(h, "bb_overview");
  assert.doesNotMatch(text, /Threads open to Dot|Listing 15/);
  const lines = text.split("\n").filter((l) => l.startsWith("- "));
  assert.equal(lines.length, 15);
  assert.match(lines[0], /Editor — waiting for the owner/);
  assert.match(lines[1], /Producer/);
  for (const thread of ["Foreign", "thr_child", "thr_group", "Finance"]) {
    const refused = await call(h, "bb_report", { thread });
    assert.equal(refused.error, true);
    assert.doesNotMatch(refused.text, /Foreign|Finance/);
  }
  // Beyond the first page, by title and by id.
  for (const thread of ["Task 229", "thr_n229"])
    assert.match((await call(h, "bb_thread", { thread })).text, /^Task 229 —/);
  const vague = await call(h, "bb_thread", { thread: "task" });
  assert.equal(vague.text.match(/\[thr_/g).length, 8);
});

test("threads with the same title are told apart by id", async (t) => {
  const h = setup(t, {
    access: "all-except-listed",
    threads: "",
    list: paged([row("thr_a", "Blog"), row("thr_b", "Blog")]),
  });
  const { text, error } = await call(h, "bb_thread", { thread: "Blog" });
  assert.equal(error, true);
  assert.match(text, /thr_a.*thr_b/s);
  assert.equal((await call(h, "bb_thread", { thread: "thr_b" })).error, false);
});

// Records every send. `reply` stands for the answer of BB.
function office(t, options = {}) {
  const sent = [];
  const pushed = [];
  const h = setup(t, {
    sending: true,
    send: async (args) => {
      sent.push(args);
      return (options.reply ?? (() => ({ delivery: "sent" })))();
    },
    push: async (args) => {
      pushed.push(args);
      return { channels: ["mobile"] };
    },
    ...options,
  });
  const send = (text, thread = "producer", other = {}) =>
    call(h, "bb_task_send", { thread, text, ...other });
  return { h, sent, pushed, send };
}

test("while sending is off its tool does not exist", async (t) => {
  const h = setup(t, { send: async () => assert.fail("sent") });
  const { result, error } = await rpc(h, "tools/call", {
    name: "bb_task_send",
    arguments: { thread: "Producer", text: "Hello" },
  });
  assert.ok(error || result.isError);
  await h.behavior.setSettings({ sending: true });
  const { tools } = (await rpc(h, "tools/list", {})).result;
  assert.deepEqual(
    tools.slice(3).map((x) => [x.name, x.annotations.readOnlyHint]),
    [["bb_task_send", false]],
  );
});

test("a task goes out in one step, word for word", async (t) => {
  const { sent, pushed, send } = office(t);
  const { text, error } = await send(" Make subtitles for the video ");
  assert.equal(error, false);
  assert.match(text, /was sent to Studio · Producer\./);
  assert.equal(sent.length, 1);
  const [{ threadId, mode, originPluginId, input }] = sent;
  assert.deepEqual(
    [threadId, mode, originPluginId],
    ["thr_one", "steer-if-active", "dot-bridge"],
  );
  assert.equal(input[0].text, preface + "Make subtitles for the video");
  assert.equal(pushed.length, 1);
  assert.equal(pushed[0].input.threadId, "thr_one");
  // The notification leaves the machine, so the task text stays out of it.
  assert.doesNotMatch(JSON.stringify(pushed), /subtitles/);
});

test("the same words reach a thread once, other words and threads go through", async (t) => {
  const { sent, send } = office(t, { threads: "thr_one thr_two" });
  const answers = await Promise.all([send("Go on"), send("Go on")]);
  assert.equal(answers.filter((a) => a.error).length, 1);
  assert.match(answers.find((a) => a.error).text, /was not sent again/);
  await send("Go on, please");
  await send("Go on", "Editor");
  assert.equal(sent.length, 3);
  t.mock.method(Date, "now", () => now + 60 * 60_000);
  assert.equal((await send("Go on")).error, false);
  assert.equal(sent.length, 4);
});

test("an uncertain send is never repeated", async (t) => {
  const { h, sent, pushed, send } = office(t, {
    reply: () => {
      throw Error("socket PRIVATE");
    },
  });
  const lost = await send("Make subtitles");
  assert.equal(lost.error, true);
  assert.match(lost.text, /may have arrived\. Do not send it again/);
  assert.doesNotMatch(lost.text, /PRIVATE/);
  assert.match((await send("Make subtitles")).text, /was not sent again/);
  assert.equal(sent.length, 1);
  assert.equal(pushed.length, 0);
  assert.doesNotMatch(JSON.stringify(h.inspection.logEntries), /subtitles/);
});

test("a task joins the current work unless the owner asks to wait", async (t) => {
  const { sent, send } = office(t);
  await send("One");
  await send("Two", "producer", { when: "after_current_work" });
  assert.deepEqual(
    sent.map((x) => x.mode),
    ["steer-if-active", "queue-if-active"],
  );
});

test("a waiting task and a lost notification are reported", async (t) => {
  const { send } = office(t, {
    reply: () => ({ delivery: "queued", queuedMessage: { id: "q" } }),
    push: async () => ({ channels: [] }),
  });
  const { text } = await send("Make subtitles");
  assert.match(text, /waits for the agent to finish/);
  assert.match(text, /did not reach the owner/);
});

test("a task cannot reach a closed or an unclear thread", async (t) => {
  const { sent, send } = office(t);
  for (const name of ["Editor", "Finance", "thr_secret"]) {
    const { error, text } = await send("Hello", name);
    assert.equal(error, true);
    assert.doesNotMatch(text, /Editor|Finance/);
  }
  assert.equal(sent.length, 0);
  const two = office(t, { threads: "thr_one thr_two" });
  assert.match((await two.send("Hello", "studio")).text, /Several threads/);
  assert.equal(two.sent.length, 0);
});

test("nothing is opened by default and archived threads disappear", async (t) => {
  const closed = setup(t, { threads: "" });
  assert.match((await call(closed, "bb_overview")).text, /No threads are open/);
  const h = setup(t, { list: async () => [{ ...producer, archivedAt: now }] });
  assert.equal((await call(h, "bb_report")).error, true);
});

test("a BB failure gives no details", async (t) => {
  const h = setup(t, {
    list: async () => {
      throw Error("token=PRIVATE /home/dev");
    },
  });
  const { error, text } = await call(h, "bb_overview");
  assert.equal(error, true);
  assert.match(text, /did not answer/);
  assert.doesNotMatch(text, /PRIVATE|home/);
  assert.doesNotMatch(JSON.stringify(h.inspection.logEntries), /PRIVATE/);
  assert.match(
    h.inspection.logEntries.at(-1).message,
    /A request from Dot failed/,
  );
});

test("the command shows the same codes, newest first, without report texts", async (t) => {
  const h = setup(t);
  const texts = [];
  for (let n = 0; n < 23; n++)
    texts.push((await call(h, "bb_report")).text.slice(-4));
  const { stdout, exitCode } = await h.behavior.runCli(["status"]);
  assert.equal(exitCode, 0);
  assert.deepEqual(
    [...stdout.matchAll(/code (\d{4})/g)].map((m) => m[1]),
    texts.reverse().slice(0, 20),
  );
  assert.doesNotMatch(stdout, /video/);
});

test("settings accept thread ids only, times are easy to speak", () => {
  assert.ok(validThreads("") && validThreads("thr_one, thr_two"));
  assert.ok(!validThreads("Finance") && !validThreads("thr_one *"));
  assert.ok(
    !validThreads(Array.from({ length: 201 }, (_, n) => "thr_" + n).join(" ")),
  );
  assert.equal(ago(0, 30_000), "just now");
  assert.equal(ago(0, 5 * 60_000), "5 minutes ago");
  assert.equal(ago(0, 2 * 86_400_000), "2 days ago");
});

async function until(check) {
  for (let n = 0; n < 200; n++) {
    const value = await check().catch(() => undefined);
    if (value) return value;
    await sleep(20);
  }
  assert.fail("timeout");
}
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
// Stands in for the OpenAI client. Records what it was given and waits.
async function tunnelHost(t, script, settings = {}) {
  const h = createFakePluginHost({
    pluginId: "dot-bridge",
    settings: { apiKey: "sk-private", tunnelId: "tunnel_private", ...settings },
    sdk: {
      threads: { list: async () => [] },
      plugins: { token: async () => ({ ok: true, token: "PLUGIN-TOKEN" }) },
    },
  });
  t.after(() => h.harness.lifecycle.dispose());
  plugin(h.bb);
  const folder = h.bb.storage.experimental_directory();
  await mkdir(dirname(clientPath(folder)), { recursive: true });
  if (windows) await copyFile(process.execPath, clientPath(folder));
  else await symlink(process.execPath, clientPath(folder));
  await writeFile(join(folder, "run"), script);
  const file = (name) => readFile(join(folder, name), "utf8");
  return { ...h, folder, file };
}
const waiting = `
  const { writeFileSync } = require("node:fs");
  writeFileSync("args", process.argv.slice(2).join("\\n"));
  writeFileSync("env", Object.entries(process.env).map(pair => pair.join("=")).join("\\n"));
  console.log('{"level":"INFO","msg":"quiet"}');
  for (let i = 0; i < 2; i++)
    console.log('{"level":"ERROR","msg":"rejected","error":"key sk-private for tunnel_private"}');
  writeFileSync("pid", String(process.pid));
  setTimeout(() => {}, 60000);
`;

test("the client gets its secrets outside the command line and stops with the plugin", async (t) => {
  process.env.DOT_BRIDGE_LEAK = "1";
  t.after(() => delete process.env.DOT_BRIDGE_LEAK);
  const { harness, file, folder } = await tunnelHost(t, waiting);
  const service = harness.behavior.runService("tunnel");
  const pid = Number(await until(() => file("pid")));
  const args = await file("args");
  assert.match(
    args,
    /--mcp\.server-url=http:\/\/127\.0\.0\.1:\d+\/api\/v1\/plugins\/dot-bridge\/http\/mcp/,
  );
  assert.doesNotMatch(args, /sk-private|tunnel_private|PLUGIN-TOKEN/);
  const env = await file("env");
  if (windows) {
    assert.match(args, /--health\.listen-addr=127\.0\.0\.1:0/);
    assert.ok(args.includes("--health.url-file=" + join(folder, "health.url")));
    assert.equal(args.match(/env:BB_PLUGIN_TOKEN/g).length, 2);
    assert.match(env, /BB_PLUGIN_TOKEN=PLUGIN-TOKEN/);
    await assert.rejects(file("plugin-token"), { code: "ENOENT" });
    await writeFile(join(folder, "health.url"), "http://127.0.0.1:12345");
  } else {
    assert.equal(await file("plugin-token"), "PLUGIN-TOKEN");
    assert.equal(
      (await stat(join(folder, "plugin-token"))).mode & 0o777,
      0o600,
    );
    assert.match(args, /--health\.unix-socket=/);
  }
  assert.match(env, /CONTROL_PLANE_API_KEY=sk-private/);
  assert.match(env, /CONTROL_PLANE_TUNNEL_ID=tunnel_private/);
  assert.doesNotMatch(env, /DOT_BRIDGE_LEAK/);
  const logs = await until(async () => {
    const text = JSON.stringify(harness.inspection.logEntries);
    return text.includes("rejected") && text;
  });
  assert.doesNotMatch(logs, /sk-private|tunnel_private|quiet/);
  assert.equal(logs.match(/rejected/g).length, 1);
  assert.ok(alive(pid));
  service.controller.abort();
  await service.done;
  assert.ok(!alive(pid));
  if (windows) await assert.rejects(file("health.url"), { code: "ENOENT" });
});

test("status uses only the local client health endpoint", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "dot-bridge-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  let ready = "ready";
  const server = createServer((req, res) => {
    res.end(req.url === "/readyz" ? ready : JSON.stringify({ status: "ok" }));
  });
  if (windows) server.listen(0, "127.0.0.1");
  else server.listen(join(folder, "health.sock"));
  await once(server, "listening");
  t.after(() => new Promise((resolve) => server.close(resolve)));
  if (windows) {
    const file = join(folder, "health.url");
    const port = server.address().port;
    await writeFile(file, "http://example.org@127.0.0.1:" + port);
    assert.equal(await tunnelState(folder), "not running");
    await writeFile(file, "http://127.0.0.1:" + port + "\n");
  }
  assert.equal(await tunnelState(folder), "connected to OpenAI");
  ready = "probe failed";
  assert.equal(await tunnelState(folder), "cannot reach this plugin");
});

test("the switch stops and starts the client, a new key restarts it", async (t) => {
  const { harness, file, folder } = await tunnelHost(t, waiting, {
    tunnel: false,
  });
  const service = harness.behavior.runService("tunnel");
  await sleep(100);
  await assert.rejects(file("pid"));
  const status = async () => (await harness.behavior.runCli(["status"])).stdout;
  assert.match(await status(), /Tunnel: off/);
  await harness.behavior.setSettings({ tunnel: true });
  const pid = Number(await until(() => file("pid")));
  assert.match(await status(), /Tunnel: not running/);
  await rm(join(folder, "pid"));
  await harness.behavior.setSettings({ apiKey: "sk-second" });
  const next = Number(await until(() => file("pid")));
  assert.ok(!alive(pid) && alive(next));
  assert.match(await file("env"), /CONTROL_PLANE_API_KEY=sk-second/);
  await harness.behavior.setSettings({ tunnel: false });
  await until(async () => !alive(next));
  service.controller.abort();
  await service.done;
});

test("a crash fails the service, missing settings ask for configuration", async (t) => {
  const crashed = await tunnelHost(t, "process.exit(3)");
  await assert.rejects(
    crashed.harness.behavior.runService("tunnel").done,
    /exited: 3/,
  );
  for (const settings of [{ apiKey: "" }, { tunnelId: "" }]) {
    const { harness, file } = await tunnelHost(t, waiting, settings);
    const run = harness.behavior.runService("tunnel");
    await run.done.catch((error) =>
      assert.equal(error.name, "NeedsConfigurationError"),
    );
    assert.match(
      JSON.stringify(harness.inspection.needsConfigurationMessages),
      /Add the OpenAI API key and the tunnel ID/,
    );
    await assert.rejects(file("pid"));
  }
});

// A minimal archive with one compressed and one stored file.
function archive(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, body, method] of files) {
    const data = method ? deflateRawSync(body) : Buffer.from(body);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(method, 10);
    entry.writeUInt32LE(data.length, 20);
    entry.writeUInt32LE(body.length, 24);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(offset, 42);
    parts.push(head, Buffer.from(name), data);
    central.push(entry, Buffer.from(name));
    offset += 30 + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

test("the client is downloaded once, checked and made executable", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "dot-bridge-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const zip = archive([
    ["LICENSE", "text", 0],
    [basename(clientPath(folder)), "#!/bin/sh\n".repeat(50), 8],
  ]);
  let reply = () => new Response(zip);
  const fetched = t.mock.method(globalThis, "fetch", async () => reply());
  const { signal } = new AbortController();
  const url = "https://example.com/client.zip";
  const sha256 = createHash("sha256").update(zip).digest("hex");

  await assert.rejects(
    ensureClient(folder, { url, sha256: "0".repeat(64) }, signal),
    /wrong checksum/,
  );
  reply = () => new Response("", { status: 404 });
  await assert.rejects(
    ensureClient(folder, { url, sha256 }, signal),
    /HTTP 404/,
  );
  await assert.rejects(access(clientPath(folder)));

  reply = () => new Response(zip);
  await mkdir(join(folder, "client-0.0.1"));
  const path = await ensureClient(folder, { url, sha256 }, signal);
  assert.equal(path, clientPath(folder));
  assert.equal(await readFile(path, "utf8"), "#!/bin/sh\n".repeat(50));
  if (!windows) assert.equal((await stat(path)).mode & 0o777, 0o700);
  await assert.rejects(access(join(folder, "client-0.0.1")));
  const before = fetched.mock.callCount();
  await ensureClient(folder, { url, sha256 }, signal);
  assert.equal(fetched.mock.callCount(), before);

  assert.equal(String(await unzip(zip, "LICENSE")), "text");
  await assert.rejects(unzip(zip, "other"), /has no other/);
  await assert.rejects(unzip(Buffer.from("no"), "LICENSE"), /damaged/);
});

test("the version told to ChatGPT is the version of the package", async (t) => {
  const { version } = JSON.parse(
    await readFile(new URL("../package.json", import.meta.url), "utf8"),
  );
  const { result } = await rpc(setup(t), "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test", version: "1" },
  });
  assert.equal(result.serverInfo.version, version);
});
