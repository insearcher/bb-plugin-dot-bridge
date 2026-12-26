import test from "node:test";
import assert from "node:assert/strict";
import { liveProtocol, prepareLive } from "../lib/live-call.ts";
import { LiveCall, reportChunks } from "../native/web/rtc.js";

const signal = () => new AbortController().signal;
const context = {
  topic: "Страница",
  report: "Готова личная версия",
  sending: true,
};
const ticket = () => ({
  transport: { type: "webrtc", sdp: "v=0 test answer" },
  expires_at: Math.floor(Date.now() / 1000) + 60,
});
const offer = { type: "offer", sdp: "v=0 test offer" };

test("Instant Connect requests contain no report, thread title or long-lived key in the window", async (t) => {
  const writes = [];
  let checks = 0;
  const fetch = t.mock.method(globalThis, "fetch", async (url, request) => {
    assert.equal(url, "https://api.openai.com/v1/live/connections");
    assert.equal(request.headers.Authorization, "Bearer private-live-key");
    const body = JSON.parse(request.body);
    assert.equal(body.transport.sdp, offer.sdp);
    assert.equal(body.session.store, false);
    assert.equal(body.session.model, "gpt-live-1.1");
    assert.doesNotMatch(
      request.body,
      /private-live-key|Готова личная версия|Страница|thr_test/,
    );
    return Response.json(ticket(), { status: 201 });
  });
  const options = {
    title: context.topic,
    threadId: "thr_test",
    key: "private-live-key",
    accept: async () => {
      checks++;
      return context;
    },
  };
  const receive = liveProtocol(options, signal(), (msg) => writes.push(msg));
  await receive(JSON.stringify({ type: "ready" }));
  await receive(JSON.stringify(offer));
  assert.equal(checks, 0);
  assert.deepEqual(
    writes.map((m) => m.type),
    ["init", "ticket"],
  );
  assert.doesNotMatch(
    JSON.stringify(writes),
    /private-live-key|Готова личная версия/,
  );
  await receive(JSON.stringify({ type: "exit" }));
  await receive(JSON.stringify({ type: "answer" }));
  assert.equal(checks, 0);
  assert.equal(fetch.mock.callCount(), 1);
});

test("an early answer still negotiates exactly one ticket and only a connected user can send", async (t) => {
  const output = [],
    sent = [];
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    Response.json(ticket()),
  );
  const handler = liveProtocol(
    {
      title: "Test",
      threadId: "thr_test",
      key: "sk-voice",
      accept: async () => context,
      send: async (text) => {
        sent.push(text);
        return true;
      },
    },
    signal(),
    (x) => output.push(x),
  );
  const event = (type, props = {}) =>
    handler(JSON.stringify({ type, ...props }));
  await event("answer");
  await event("answer");
  await event("task", { text: "before connection" });
  await event("offer", offer);
  await event("offer", offer);
  await event("started");
  await event("task", { text: " next step ", threadId: "thr_other" });
  await event("ended");
  await event("task", { text: "after end" });
  assert.deepEqual(sent, ["next step"]);
  assert.equal(fetch.mock.callCount(), 1);
  assert.deepEqual(
    output.map((x) => x.type),
    ["context", "ticket", "task-result"],
  );
});

test("no key or preview prevents the window from reaching live services", async (t) => {
  const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail());
  for (const settings of [
    { key: "", preview: false },
    { key: "sk-ignored", preview: true },
  ]) {
    const input = liveProtocol(
      {
        ...settings,
        accept: async () => assert.fail(),
        send: async () => assert.fail(),
      },
      signal(),
      () => assert.fail(),
    );
    for (const msg of [
      offer,
      { type: "answer" },
      { type: "started" },
      { type: "task", text: "hello" },
    ])
      await input(JSON.stringify(msg));
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test("bad credentials and expired tickets yield only safe errors", async (t) => {
  const fetch = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response("sk-sensitive", { status: 401 }),
  );
  assert.deepEqual(await prepareLive("sk-sensitive", offer.sdp, signal()), {
    type: "error",
    code: "401",
  });
  fetch.mock.mockImplementation(async () =>
    Response.json({ ...ticket(), expires_at: 1 }),
  );
  assert.deepEqual(await prepareLive("sk-sensitive", offer.sdp, signal()), {
    type: "error",
    code: "ticket",
  });
});

test("long Unicode reports travel in bounded ordered updates", () => {
  const report = "🚀 Что готово? ".repeat(440);
  const parts = reportChunks("Тест", report);
  assert.ok(parts.every((s) => Buffer.byteLength(s) <= 450));
  assert.equal(JSON.parse(parts.join("")).report, report);
});

function rtc(t, getTrack) {
  const sent = [],
    posted = [],
    events = [],
    track = {
      enabled: true,
      stop() {
        this.stopped = true;
      },
    };
  let microphones = 0;
  const dc = {
    readyState: "open",
    send: (value) => sent.push(JSON.parse(value)),
    close: () => events.push("close-channel"),
  };
  class Peer {
    iceGatheringState = "complete";
    addTransceiver(kind) {
      assert.equal(kind, "audio");
      return {
        replaceTrack: async () => {},
        sender: { replaceTrack: async () => events.push("attach") },
      };
    }
    createDataChannel(name) {
      assert.equal(name, "oai-events");
      return dc;
    }
    async createOffer() {
      return offer;
    }
    async setLocalDescription(o) {
      this.localDescription = o;
    }
    async setRemoteDescription() {
      events.push("activate");
    }
    close() {
      events.push("close-peer");
    }
  }
  const media = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  globalThis.RTCPeerConnection = Peer;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async () => {
        microphones++;
        if (getTrack) await getTrack();
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      },
    },
  });
  t.after(() => {
    delete globalThis.RTCPeerConnection;
    if (media) Object.defineProperty(navigator, "mediaDevices", media);
    else delete navigator.mediaDevices;
  });
  const call = new LiveCall({
    post: (m) => posted.push(m),
    connected: () => events.push("started"),
    error: (e) => events.push(e),
    caption: (role, text) => events.push([role, text]),
    silence: () => {},
    finished: () => events.push("finished"),
  });
  return { call, events, posted, sent, track, mic: () => microphones };
}

test("ringing and declining never acquire audio or activate the ticket", async (t) => {
  const { call, events, posted, mic } = rtc(t);
  await call.prepare();
  assert.deepEqual(posted, [offer]);
  call.ticket = { expiresAt: Date.now() + 30000, sdp: "v=0" };
  await call.activate();
  call.close();
  assert.equal(mic(), 0);
  assert.deepEqual(events, ["close-channel", "close-peer", "finished"]);
});

test("pickup connects once, sends only the selected context, supports mute and ends cleanly", async (t) => {
  const { call, events, sent, track, mic } = rtc(t);
  await call.prepare();
  call.context = context;
  await call.activate();
  assert.equal(mic(), 0);
  call.ticket = { expiresAt: Date.now() + 30000, sdp: "v=0" };
  await Promise.all([call.activate(), call.activate()]);
  assert.equal(mic(), 1);
  assert.deepEqual(events, ["attach", "activate"]);
  assert.equal(sent.length, 0);
  call.receive(JSON.stringify({ type: "session.started" }));
  assert.match(sent[0].content, /личная версия/);
  assert.equal(sent.at(-1).type, "session.instructions.append");
  call.receive(
    JSON.stringify({
      type: "session.output_transcript.delta",
      delta: "Готово",
    }),
  );
  assert.deepEqual(events.at(-1), ["assistant", "Готово"]);
  assert.equal(call.toggleMute(), true);
  assert.equal(track.enabled, false);
  assert.equal(call.toggleMute(), false);
  call.close();
  assert.equal(track.stopped, true);
  assert.equal(sent.at(-1).type, "session.close");
  call.receive(JSON.stringify({ type: "session.closed" }));
  assert.equal(events.at(-1), "finished");
});

test("hanging up while microphone permission is pending stops a late track", async (t) => {
  const release = Promise.withResolvers();
  const { call, events, track } = rtc(t, () => release.promise);
  await call.prepare();
  call.context = context;
  call.ticket = { expiresAt: Date.now() + 30000, sdp: "v=0" };
  const start = call.activate();
  call.close();
  release.resolve();
  await start;
  assert.equal(track.stopped, true);
  assert.ok(!events.includes("activate"));
});
