import { expect, test } from "bun:test";
import { app, assets } from "../src/server";

const files = await assets();
const server = app(files);
const host = "http://127.0.0.1:" + server.port;
const request = (path: string, origin = host) =>
  server.fetch(new Request(host + path, { headers: { origin } }), {
    upgrade() { throw new Error("Unexpected socket upgrade"); },
  } as unknown as Parameters<typeof server.fetch>[1])!;

test("only public assets and model settings are exposed", async () => {
  expect(await request("/").text()).toContain("/client.js");
  expect(request("/client.js").headers.get("content-type")).toContain("javascript");
  expect(await request("/client.js").text()).not.toContain("process.env");
  expect(request("/.env").status).toBe(404);
  expect(request("/voice?model=openai", "https://example.org").status).toBe(403);
  expect(request("/voice?model=other").status).toBe(400);
  const models = await request("/models").json() as Record<string, unknown>[];
  expect(models.map(model => model.id)).toEqual(["openai", "poly", "gemini"]);
  for (const model of models) {
    expect(Object.keys(model).sort()).toEqual(["configured", "id", "inputRate", "keyName", "label"]);
  }
});

for (const rate of [16000, 24000]) {
  test("compiled worklet frames 128-sample blocks at " + rate + " Hz", async () => {
    const code = await request("/microphone.js").text();
    const frames: Int16Array[] = [];
    class Processor {
      port = { postMessage: (data: ArrayBuffer) => frames.push(new Int16Array(data.slice(0))) };
    }
    const load = new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", code);
    type Mic = { process(inputs: Float32Array[][]): boolean };
    let mic: Mic;
    load(Processor, (name: string, Worklet: new () => Mic) => {
      expect(name).toBe("microphone");
      mic = new Worklet();
    }, rate);
    // 15 rendering quanta give 1,920 samples, exactly 6 or 4 complete frames.
    for (let i = 0; i < 15; i++) {
      const samples = new Float32Array(128);
      if (!i) samples.set([-1, 1, 0, 0.5]);
      expect(mic!.process([[samples]])).toBe(true);
    }
    expect(frames).toHaveLength(1920 / (rate / 50));
    expect(frames[0]).toHaveLength(rate / 50);
    expect(Array.from(frames[0]!.slice(0, 4))).toEqual([-32768, 32767, 0, 16384]);
    expect(frames.at(-1)?.every(value => value === 0)).toBe(true);
  });
}
