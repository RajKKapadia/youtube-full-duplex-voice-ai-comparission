import { AudioSession } from "./audio";
import type { Model, Notice } from "./protocol";

const select = document.querySelector<HTMLSelectElement>("#model")!;
const connect = document.querySelector<HTMLButtonElement>("#connect")!;
const mute = document.querySelector<HTMLButtonElement>("#mute")!;
const weatherOption = document.querySelector<HTMLLabelElement>("#weather-option")!;
const weatherDemo = document.querySelector<HTMLInputElement>("#weather-demo")!;
const status = document.querySelector("#status")!;
const log = document.querySelector("#log")!;

let models: Model[] = [];
let current: { audio: AudioSession; socket?: WebSocket; muted: boolean; ready: boolean } | undefined;
let lastSpeaker = "";
const lines = new Map<string, HTMLElement>();

function message(text: string, error = false) {
  status.textContent = text;
  status.classList.toggle("error", error);
}

function entry(label: string, text: string, id?: string) {
  let row = id ? lines.get(id) : undefined;
  if (!id && lastSpeaker === label && (label === "You" || label === "Assistant")) {
    row = log.lastElementChild as HTMLElement;
  }
  if (!row) {
    row = document.createElement("p");
    const title = document.createElement("strong");
    title.textContent = label + "  ";
    row.append(title);
    log.append(row);
    if (id) lines.set(id, row);
    lastSpeaker = label;
  }
  row.append(text);
  log.scrollTop = log.scrollHeight;
}

function selected() {
  const model = models[select.selectedIndex]!;
  weatherOption.hidden = model.id !== "gemini";
  connect.disabled = !model.configured;
  if (model.configured) message("Ready. Connect and allow microphone access.");
  else message("Set " + model.keyName + " in .env and restart Bun to connect.", true);
  return model;
}

function stop(error?: string) {
  const session = current;
  if (!session) return;
  current = undefined;
  session.socket?.close();
  session.audio.close();
  select.disabled = false;
  weatherDemo.disabled = false;
  connect.textContent = "Connect";
  connect.classList.remove("active");
  mute.disabled = true;
  mute.textContent = "Mute";
  message(error || "Disconnected. Choose a model to start again.", !!error);
}

async function start() {
  const model = selected();
  if (!model.configured) return;
  log.replaceChildren();
  lines.clear();
  lastSpeaker = "";
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) {
    return message("Open this page on localhost in a browser with microphone support.", true);
  }
  const session: NonNullable<typeof current> = {
    audio: new AudioSession(model.inputRate, model.id === "gemini"), muted: false, ready: false,
  };
  current = session;
  select.disabled = true;
  weatherDemo.disabled = true;
  connect.textContent = "Cancel";
  connect.classList.add("active");
  message("Waiting for microphone access…");
  try {
    await session.audio.start(pcm => {
      const ws = session.socket;
      if (current !== session || !session.ready || ws?.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > 64000) return stop("Audio upload stalled. Reconnect to resume.");
      // Keep the stream continuous for Gemini Duplex even while muted.
      ws.send(session.muted ? new ArrayBuffer(pcm.byteLength) : pcm);
    }, () => { if (current === session) stop("Microphone stopped."); });
    if (current !== session) return;
    message("Connecting to " + model.label + "…");
    const url = new URL("/voice", "ws://" + location.host);
    url.searchParams.set("model", model.id);
    if (model.id === "gemini" && weatherDemo.checked) url.searchParams.set("weatherDemo", "1");
    const ws = new WebSocket(url);
    session.socket = ws;
    ws.binaryType = "arraybuffer";
    ws.onclose = () => { if (current === session) stop("Connection closed. Reconnect to try again."); };
    ws.onerror = () => { if (current === session) stop("Cannot connect to the Bun server."); };
    ws.onmessage = ({ data }) => {
      if (current !== session) return;
      if (data instanceof ArrayBuffer) return session.audio.play(data, 24000);
      const event: Notice = JSON.parse(data);
      switch (event.type) {
        case "ready":
          session.ready = true;
          connect.textContent = "Disconnect";
          mute.disabled = false;
          message("Connected · Microphone on");
          return entry("Connected", event.model);
        case "caption":
          return entry(event.speaker, event.text, event.id);
        case "interrupt":
          return session.audio.interrupt();
        case "tool":
          return entry(event.name, JSON.stringify(event.args) + " → " + JSON.stringify(event.result));
        case "simulated_tool":
          return entry("Simulated · " + event.name, JSON.stringify(event.args) + " → " + JSON.stringify(event.result));
        case "error":
          return stop(event.message);
      }
    };
  } catch (error) {
    if (current === session) stop(error instanceof Error ? error.message : "Could not start audio.");
  }
}

select.onchange = selected;
connect.onclick = () => current ? stop() : start().catch(error => message(error.message, true));
mute.onclick = () => {
  if (!current) return;
  current.muted = !current.muted;
  current.audio.mute(current.muted);
  mute.textContent = current.muted ? "Unmute" : "Mute";
  message(current.muted ? "Connected · Muted" : "Connected · Microphone on");
};
window.addEventListener("pagehide", () => stop());

try {
  models = await (await fetch("/models")).json();
  for (const model of models) select.add(new Option(model.label, model.id));
  select.selectedIndex = Math.max(0, models.findIndex(m => m.configured));
  selected();
} catch {
  message("Cannot load models. Check the Bun server and refresh.", true);
}
