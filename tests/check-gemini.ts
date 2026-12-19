// Opt-in live check. Only synthetic speech goes to Google, never microphone input.
import { models } from "../src/providers";
import { connect } from "../src/relay";
import type { Notice } from "../src/protocol";

const key = process.env.GEMINI_API_KEY?.trim();
if (!key) throw new Error("Set GEMINI_API_KEY in .env first.");
const model = models.find(m => m.id === "gemini")!;
const frameMs = 20;
const frameBytes = model.inputRate * 2 * frameMs / 1000;
const silence = (ms: number) => Buffer.alloc(ms / frameMs * frameBytes);

function speech(text: string) {
  const audio = Bun.spawnSync([
    "ffmpeg", "-nostdin", "-v", "error", "-f", "lavfi", "-i", "flite=voice=slt:text=" + text,
    "-ar", String(model.inputRate), "-ac", "1", "-f", "s16le", "-",
  ]);
  if (!audio.success || !audio.stdout.length) throw new Error("This check needs FFmpeg with the flite filter.");
  const padding = (frameBytes - audio.stdout.length % frameBytes) % frameBytes;
  return Buffer.concat([audio.stdout, Buffer.alloc(padding)]);
}

const interrupt = Bun.argv.includes("--interrupt");
const weatherDemo = Bun.argv.includes("--demo");
const intro = interrupt ? speech("Please explain how a solar eclipse happens in detail.") : null;
const weather = speech(interrupt ? "Instead please check the weather in Mumbai." : "What is the weather in Mumbai right now?");
let ready = false;
let answering = false;
let asked = false;
let success = false;
let simulated = false;
let answer = "";
function heardWeather() {
  return /\b27\b|twenty[ -]seven/i.test(answer) && /partly cloudy/i.test(answer);
}
let failure = "";
const relay = connect({
  data: { model, weatherDemo },
  send(data) {
    if (typeof data !== "string") return 1;
    const notice: Notice = JSON.parse(data);
    if (notice.type !== "error") console.log(notice);
    if (notice.type === "ready") ready = true;
    if (notice.type === "error") failure = notice.message;
    if (notice.type === "caption" && notice.speaker === "Assistant") {
      answering = true;
      if (asked) answer += notice.text;
    }
    if (asked && (notice.type === "tool" || notice.type === "simulated_tool") && notice.name === "get_weather") {
      const result = notice.result as { city?: string; temperature_c?: number };
      if (result.city?.toLowerCase() === "mumbai" && result.temperature_c === 27) {
        if (notice.type === "tool") success = true;
        else simulated = true;
      }
    }
    return 1;
  },
  close() {},
}, key);

async function stream(audio: Buffer, until = () => false) {
  const start = performance.now();
  for (let i = 0; i < audio.length && !failure && !until(); i += frameBytes) {
    relay.input(audio.subarray(i, i + frameBytes));
    await Bun.sleep(Math.max(0, start + (i / frameBytes + 1) * frameMs - performance.now()));
  }
}

try {
  while (!ready && !failure) await Bun.sleep(20); // The relay enforces its connection timeout.
  if (ready) {
    await stream(silence(1000));
    if (intro) {
      // Duplex can start answering before the last input frame has finished.
      answering = false;
      await stream(intro);
      await stream(silence(10_000), () => answering);
      if (!answering && !failure) failure = "No assistant transcript to interrupt.";
    }
    asked = true;
    await stream(weather);
    await stream(silence(20_000), () => weatherDemo ? heardWeather() && (success || simulated) : success);
    if (success && !weatherDemo) await stream(silence(5_000)); // Keep listening for the spoken answer.
  }
} finally {
  relay.close();
  console.info("Gemini Live session", JSON.stringify(relay.geminiStats));
}
if (!failure && weatherDemo) {
  if (!heardWeather()) failure = "The demo answer did not include 27 and partly cloudy. Check the captions.";
  else if (!success && !simulated) failure = "Missing Mumbai weather log entry.";
  else console.log(success ? "Demo answer with a Gemini weather call." : "Demo answer with a simulated weather call.");
} else if (!failure && !relay.geminiStats?.functionCalls) {
  failure = "Gemini sent no function_call within 20 seconds of the question.";
} else if (!failure && (!success || !relay.geminiStats?.resultsSent)) {
  failure = "Gemini requested a tool, but no successful Mumbai weather exchange followed. Check the tool arguments above.";
}
if (failure) {
  console.error(failure);
  process.exitCode = 1;
}
