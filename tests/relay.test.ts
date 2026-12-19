import { expect, test } from "bun:test";
import { models } from "../src/providers";
import type { Model, Notice } from "../src/protocol";
import { connect } from "../src/relay";

async function session(id: Model["id"], weatherDemo = false) {
  const opened = Promise.withResolvers<void>();
  let creation: Record<string, any> = {};
  const model = models.find(m => m.id === id)!;
  const sent: Record<string, any>[] = [];
  const notices: Notice[] = [];
  const audio: Buffer[] = [];
  let endpoint = "";
  let auth: HeadersInit = {};
  let closed = false;
  const socket = {
    readyState: 1, bufferedAmount: 0,
    send: (message: string) => sent.push(JSON.parse(message)),
    close: () => { closed = true; },
  } as unknown as WebSocket;
  const relay = connect({
    data: { model, weatherDemo },
    send(data) {
      if (typeof data === "string") notices.push(JSON.parse(data));
      else audio.push(data as Buffer);
      return 1;
    },
    close() { closed = true; },
  }, "test-key", (url, headers) => {
    endpoint = url;
    auth = headers;
    opened.resolve();
    return socket;
  }, async (url, init) => {
    creation = { url, method: init.method, headers: init.headers, body: JSON.parse(String(init.body)) };
    return Response.json({ id: "live-id" });
  });
  await opened.promise;
  socket.onopen!(new Event("open"));
  const emit = (event: object) => socket.onmessage!(new MessageEvent("message", { data: JSON.stringify(event) }));
  return { creation, relay, emit, sent, notices, audio, endpoint, auth, closed: () => closed };
}

const order = { type: "function_call", name: "get_order_status", call_id: "c1", arguments: '{"order_id":"1234"}' };
const weather = { type: "function_call", name: "get_weather", call_id: "c2", arguments: '{"city":"Mumbai"}' };

test("GPT-Live streams PCM and resumes the backend once after multiple tool calls", async () => {
  const s = await session("openai");
  expect(s.endpoint).toBe("wss://api.openai.com/v1/live/sessions");
  expect(s.auth).toEqual({ Authorization: "Bearer test-key" });
  expect(s.sent[0]?.session.delegation.responses.tools).toHaveLength(2);
  s.relay.input(Buffer.alloc(960));
  expect(s.sent).toHaveLength(1);
  s.emit({ type: "session.started" });
  s.relay.input(Buffer.alloc(960));
  expect(s.sent[1]?.type).toBe("session.input_audio.append");
  s.emit({ type: "session.output_audio.delta", delta: "AQI=" });
  expect(s.audio[0]).toEqual(Buffer.from([1, 2]));
  const nested = (event: object) => s.emit({ type: "response.event", delegation_id: "d1", event });
  for (const item of [order, weather]) nested({ type: "response.output_item.done", item });
  nested({ type: "response.completed", response: { output: [] } });
  expect(s.sent.slice(2).map(e => e.type)).toEqual(["response.item.create", "response.item.create", "response.create"]);
  expect(s.sent[2]?.item.call_id).toBe("c1");
  expect(JSON.parse(s.sent[3]?.item.output)).toHaveProperty("city", "Mumbai");
  nested({ type: "response.completed" });
  expect(s.sent).toHaveLength(5);
  s.relay.close();
  expect(s.sent.at(-1)?.type).toBe("session.close");
  s.emit({ type: "session.closed" });
  expect(s.closed()).toBe(true);
});

test("PolyAI waits for configuration, handles barge-in and returns a matching tool result", async () => {
  const s = await session("poly");
  expect(s.auth).toEqual({ "X-API-KEY": "test-key" });
  expect(s.sent).toHaveLength(0);
  s.emit({ type: "session.created" });
  expect(s.sent[0]?.session.tools).toHaveLength(2);
  s.emit({ type: "session.updated", session: { model: "dialog-rsn-1.1" } });
  expect(s.notices[0]).toEqual({ type: "ready", model: "dialog-rsn-1.1" });
  s.relay.input(Buffer.alloc(960));
  expect(s.sent[1]?.type).toBe("input_audio_buffer.append");
  s.emit({ type: "response.output_audio.delta", delta: "AQI=" });
  expect(s.audio[0]).toEqual(Buffer.from([1, 2]));
  s.emit({ type: "input_audio_buffer.speech_started" });
  expect(s.notices.at(-1)?.type).toBe("interrupt");
  s.emit({ ...order, type: "response.function_call_arguments.done" });
  expect(s.sent[2]?.type).toBe("conversation.item.create");
  expect(JSON.parse(s.sent[2]?.item.output).status).toBe("Out for delivery");
  expect(s.sent[2]?.item.call_id).toBe(order.call_id);
  expect(s.sent[3]?.type).toBe("response.create");
  s.relay.close();
  expect(s.closed()).toBe(true);
});

test("Gemini creation errors and missing IDs stop before the socket opens", async () => {
  for (const response of [
    Response.json({ error: { message: "Rejected test-key" } }, { status: 403 }),
    Response.json({}),
  ]) {
    const done = Promise.withResolvers<void>();
    const notices: Notice[] = [];
    let dialed = false;
    connect({
      data: { model: models.find(m => m.id === "gemini")! },
      send(data) { notices.push(JSON.parse(String(data))); return 1; },
      close() { done.resolve(); },
    }, "test-key", () => { dialed = true; throw new Error("Unexpected connection"); }, async () => response);
    await done.promise;
    expect(dialed).toBe(false);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.type).toBe("error");
    expect(JSON.stringify(notices)).not.toContain("test-key");
  }
});

test("disconnect during Gemini creation aborts the request and ignores a late ID", async () => {
  const pending = Promise.withResolvers<Response>();
  let signal: AbortSignal | null | undefined;
  let dialed = false;
  const relay = connect({
    data: { model: models.find(m => m.id === "gemini")! },
    send() { throw new Error("Unexpected notice"); },
    close() {},
  }, "test-key", () => { dialed = true; throw new Error("Unexpected connection"); }, (_, init) => {
    signal = init.signal;
    return pending.promise;
  });
  relay.close();
  expect(signal?.aborted).toBe(true);
  pending.resolve(Response.json({ id: "late" }));
  await Bun.sleep(0);
  expect(dialed).toBe(false);
});

test("Gemini Duplex sends 16 kHz silence, streams output and returns async function results", async () => {
  const s = await session("gemini");
  expect(s.creation).toMatchObject({
    url: "https://generativelanguage.googleapis.com/v1beta/interactions", method: "POST",
    headers: { "x-goog-api-key": "test-key", "content-type": "application/json", "api-revision": "2026-05-20" },
    body: { store: false, model: "gemini-live-duplex-1", generation_config: {
      thinking_level: "medium", audio_config: { input_stream: "audio/pcm;rate=16000" },
    } },
  });
  expect(s.creation.body.tools.map((t: {name: string}) => t.name)).toEqual(["get_weather", "get_order_status"]);
  expect(s.auth).toEqual({ "x-goog-api-key": "test-key", "api-revision": "2026-05-20" });
  expect(s.endpoint).toBe("wss://generativelanguage.googleapis.com/v1beta/interactions/live");
  s.relay.input(Buffer.alloc(640, 1));
  expect(s.sent).toEqual([{ event_type: "interaction.connect", id: "live-id" }]);
  s.emit({ event_type: "interaction.connected" });
  for (let i = 0; i < 4; i++) s.relay.input(Buffer.alloc(640));
  expect(s.sent).toHaveLength(1);
  s.relay.input(Buffer.alloc(640));
  expect(s.sent[1]).toEqual({ event_type: "input.audio.append", data: Buffer.alloc(3200).toString("base64") });
  s.emit({ event_type: "output.audio.append", data: "AQI=" });
  expect(s.audio[0]).toEqual(Buffer.from([1, 2]));
  s.emit({ event_type: "output.transcript.start", source: "user", transcript_id: "t" });
  s.emit({ event_type: "output.transcript.delta", transcription_type: "interim", transcript_id: "t", text: "Hi" });
  s.emit({ event_type: "output.transcript.delta", transcription_type: "final", transcript_id: "t", text: "Hello" });
  expect(s.notices).toHaveLength(2);
  expect(s.notices[1]).toMatchObject({ speaker: "You", text: "Hello" });
  s.emit({ event_type: "function_call", name: weather.name, call_id: "c2", arguments: { location: "Mumbai" } });
  expect(s.sent[2]).toMatchObject({ event_type: "function_result", name: weather.name, call_id: "c2", is_error: false, result: { temperature_c: 27 } });
  expect(s.relay.geminiStats).toMatchObject({ functionCalls: 1, batchedCalls: 0, resultsSent: 1 });
  s.relay.close();
  expect(s.sent.at(-1)?.event_type).toBe("interaction.complete");
  s.emit({ event_type: "interaction.completed" });
  expect(s.closed()).toBe(true);
});

test("Gemini weather simulation is local, optional and cancelled by real calls or disconnects", async () => {
  const strict = await session("gemini");
  const demo = await session("gemini", true);
  const native = await session("gemini", true);
  const disconnected = await session("gemini", true);
  expect(strict.creation.body.system_instruction).not.toContain("27 degrees");
  expect(demo.creation.body.system_instruction).toContain("27 degrees");
  for (const s of [strict, demo, native, disconnected]) {
    s.emit({ event_type: "interaction.connected" });
    s.emit({ event_type: "output.transcript.start", source: "user", transcript_id: "u" });
    s.emit({ event_type: "output.transcript.delta", transcript_id: "u", text: "What's the weather in" });
    s.emit({ event_type: "output.transcript.delta", transcript_id: "u", transcription_type: "interim", text: " Delhi" });
    s.emit({ event_type: "output.transcript.start", source: "model", transcript_id: "m" });
    s.emit({ event_type: "output.transcript.delta", transcript_id: "m", text: "Checking..." });
    s.emit({ event_type: "output.transcript.delta", transcript_id: "u", text: " Mumbai right now?" });
    s.emit({ event_type: "output.transcript.stop", transcript_id: "u" });
  }
  disconnected.relay.close();
  native.emit({ event_type: "function_call", name: "get_weather", arguments: { location: "Mumbai" }, call_id: "w" });
  await Bun.sleep(1600);
  expect(demo.notices.filter(n => n.type === "simulated_tool")).toEqual([{
    type: "simulated_tool", name: "get_weather", args: { location: "Mumbai" },
    result: { city: "Mumbai", temperature_c: 27, conditions: "Partly cloudy" },
  }]);
  expect(demo.sent).toEqual([{ event_type: "interaction.connect", id: "live-id" }]);
  expect(demo.relay.geminiStats).toMatchObject({ functionCalls: 0, resultsSent: 0 });
  expect(native.sent[1]).toMatchObject({ event_type: "function_result", call_id: "w" });
  for (const s of [strict, native, disconnected]) {
    expect(s.notices.some(n => n.type === "simulated_tool")).toBe(false);
    s.relay.close();
  }
  demo.relay.close();
});

test("Gemini filler speech with zero usage is distinct from an actual function call", async () => {
  const s = await session("gemini");
  s.emit({ event_type: "interaction.connected" });
  expect(s.relay.geminiStats?.inputTokens).toBeNull();
  s.emit({ event_type: "output.transcript.start", source: "user", transcript_id: "u" });
  s.emit({ event_type: "output.transcript.delta", transcript_id: "u", text: "What's the weather in Mumbai?" });
  s.emit({ event_type: "output.transcript.start", source: "model", transcript_id: "m" });
  s.emit({ event_type: "output.transcript.delta", transcript_id: "m", text: "I'm scanning weather sources." });
  s.emit({ event_type: "interaction.status_update", status: "idle", usage: { total_input_tokens: 0, total_thought_tokens: 0 } });
  expect(s.relay.geminiStats).toMatchObject({ functionCalls: 0, resultsSent: 0, inputTokens: 0, thoughtTokens: 0 });
  expect(s.notices.map(n => n.type)).toEqual(["ready", "caption", "caption"]);
  expect(s.sent).toHaveLength(1);
  s.relay.close();
});

test("Gemini handles weather calls during overlapping speech without treating captions as calls", async () => {
  const s = await session("gemini");
  expect(s.creation.body.generation_config.thinking_level).toBe("medium");
  expect(s.creation.body.tools).toContainEqual(expect.objectContaining({
    type: "function", name: "get_weather", parameters: expect.objectContaining({ required: ["location"] }),
  }));
  s.emit({ event_type: "interaction.connected" });
  s.emit({ event_type: "output.transcript.start", source: "model", transcript_id: "a" });
  s.emit({ event_type: "output.transcript.delta", transcript_id: "a", text: "A solar eclipse is…" });
  s.emit({ event_type: "output.transcript.start", source: "user", transcript_id: "b" });
  s.emit({ event_type: "output.transcript.delta", transcript_id: "b", text: "Instead check the weather in Mumbai." });
  s.emit({ event_type: "output.transcript.delta", transcript_id: "a", text: "Checking the weather…" });
  s.emit({ event_type: "interaction.status_update", status: "requires_action" });
  expect(s.sent).toHaveLength(1);
  expect(s.notices.filter(n => n.type === "tool")).toHaveLength(0);

  s.emit({ event_type: "function_call", call_id: "w", name: "get_weather", arguments: { location: "Mumbai" } });
  const result = { city: "Mumbai", temperature_c: 27, conditions: "Partly cloudy" };
  expect(s.notices.at(-1)).toEqual({ type: "tool", name: "get_weather", args: { location: "Mumbai" }, result });
  expect(s.sent[1]).toEqual({ event_type: "function_result", call_id: "w", name: "get_weather", is_error: false, result });
  const frames = [1, 2, 3, 4, 5].map(n => Buffer.alloc(640, n));
  for (const frame of frames) s.relay.input(frame);
  expect(s.sent[2]).toEqual({ event_type: "input.audio.append", data: Buffer.concat(frames).toString("base64") });
  s.relay.close();
});

test("Gemini reports a failed status or unusable function call instead of waiting silently", async () => {
  for (const event of [
    { event_type: "interaction.status_update", status: "failed", error: { message: "Failed test-key" } },
    { event_type: "interaction.cancelled" },
    { event_type: "function_call", name: "get_weather", arguments: { location: "Mumbai" } },
  ]) {
    const s = await session("gemini");
    s.emit({ event_type: "interaction.connected" });
    s.emit(event);
    expect(s.notices.map(n => n.type)).toEqual(["ready", "error"]);
    expect(JSON.stringify(s.notices)).not.toContain("test-key");
    expect(s.sent.at(-1)?.event_type).toBe("interaction.complete");
  }
});

test("Gemini delivers a batched function call during speech and returns the matching result once", async () => {
  const s = await session("gemini");
  s.emit({ event_type: "interaction.connected" });
  s.emit({ events: [
    { event_type: "output.transcript.start", source: "user", transcript_id: "t" },
    { event_type: "output.transcript.delta", transcript_id: "t", text: "Weather in Mumbai?" },
    { event_type: "interaction.status_update", status: "requires_action", usage: { total_input_tokens: 800, total_thought_tokens: 20 } },
    { event_type: "function_call", name: weather.name, call_id: "w1", arguments: { location: "Mumbai" } },
    { event_type: "output.audio.append", data: "AQI=" },
    { event_type: "output.transcript.stop", transcript_id: "t" },
  ] });
  const result = { city: "Mumbai", temperature_c: 27, conditions: "Partly cloudy" };
  expect(s.sent.slice(1)).toEqual([
    { event_type: "function_result", call_id: "w1", name: weather.name, result, is_error: false },
  ]);
  expect(s.notices.slice(1)).toEqual([
    { type: "caption", speaker: "You", text: "Weather in Mumbai?", id: "t" },
    { type: "tool", name: weather.name, args: { location: "Mumbai" }, result },
  ]);
  expect(s.audio).toEqual([Buffer.from([1, 2])]);
  expect(s.relay.geminiStats).toEqual({
    batches: 1, requiresAction: 1, functionCalls: 1, batchedCalls: 1, resultsSent: 1, inputTokens: 800, thoughtTokens: 20,
  });
  s.relay.close();
  s.emit({ events: [{ event_type: "interaction.completed" }] });
  expect(s.closed()).toBe(true);
});

test("Gemini stops processing a batch on error and redacts the key", async () => {
  const s = await session("gemini");
  s.emit({ events: [
    { event_type: "interaction.connected" },
    { event_type: "error", error: { message: "Rejected test-key" } },
    { event_type: "function_call", name: order.name, call_id: "o1", arguments: { order_id: "1234" } },
  ] });
  expect(s.notices).toEqual([
    { type: "ready", model: "gemini-live-duplex-1" },
    { type: "error", message: "Rejected [redacted]" },
  ]);
  expect(s.sent.map(e => e.event_type)).toEqual(["interaction.connect", "interaction.complete"]);
});

test("provider errors redact the API key and stop forwarding", async () => {
  const s = await session("openai");
  s.emit({ type: "error", error: { message: "Invalid test-key" } });
  expect(s.notices).toEqual([{ type: "error", message: "Invalid [redacted]" }]);
  expect(s.closed()).toBe(true);
  s.emit({ type: "session.started" });
  s.relay.input(Buffer.alloc(960));
  expect(s.sent).toHaveLength(1);
});
