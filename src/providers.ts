import type { Model, Notice } from "./protocol";
import { instructions, liveInstructions, runTool, tools, weatherDemoInstructions } from "./tools";
import { weatherSimulation } from "./weather-demo";

const liveModel = process.env.OPENAI_LIVE_MODEL || "gpt-live-1.1";
const backend = process.env.OPENAI_BACKEND_MODEL || "gpt-6-luna";
const duplex = "gemini-live-duplex-1";

const definitions = [
  { id: "openai", label: "OpenAI · " + liveModel, inputRate: 24000, keyName: "OPENAI_API_KEY" },
  { id: "poly", label: "PolyAI · Dialog-RSN-1", inputRate: 24000, keyName: "POLY_API_KEY" },
  { id: "gemini", label: "Google · " + duplex, inputRate: 16000, keyName: "GEMINI_API_KEY" },
] as const;

export const models: Model[] = definitions.map(model => ({
  ...model, configured: !!process.env[model.keyName]?.trim(),
}));

type Call = { name: string; call_id: string; arguments: unknown };
type ProviderEvent = {
  type: string;
  event_type?: string;
  session?: { model?: string };
  delta?: string;
  transcript?: string;
  item_id?: string;
  data?: string;
  source?: string;
  text?: string;
  transcription_type?: string;
  transcript_id?: string;
  status?: string;
  error?: { message?: string };
  message?: string;
  response?: { status: string; status_details?: { error?: { message?: string } } };
  event?: { type: string; item?: Call & { type: string }; response?: { error?: { message: string } } };
  delegation_id?: string;
};

export type Channel = {
  send: (event: object) => void;
  notify: (notice: Notice) => void;
  audio: (base64: string) => void;
  fail: (reason: string) => void;
};

const functions = tools.map(tool => ({ type: "function", ...tool }));

function execute(channel: Channel, call: Call) {
  let args = call.arguments;
  if (typeof args === "string") {
    try { args = JSON.parse(args); } catch { args = null; }
  }
  const result = runTool(call.name, args);
  channel.notify({ type: "tool", name: call.name, args, result });
  return result;
}

function output(channel: Channel, call: Call) {
  return { type: "function_call_output", call_id: call.call_id, output: JSON.stringify(execute(channel, call)) };
}

function openai(key: string, channel: Channel) {
  // Live wraps the backend Responses stream. Its completed event omits the output items.
  const calls = new Map<string, Call[]>();
  return {
    url: "wss://api.openai.com/v1/live/sessions",
    headers: { Authorization: "Bearer " + key },
    start() {
      channel.send({
        type: "session.start",
        session: {
          model: liveModel,
          instructions: liveInstructions,
          audio: { format: { type: "audio/pcm", rate: 24000 }, output: { voice: "marin" } },
          delegation: {
            type: "responses",
            responses: { model: backend, instructions, tools: functions, tool_choice: "auto" },
          },
        },
      });
    },
    input: (audio: string) => ({ type: "session.input_audio.append", audio }),
    end: { type: "session.close" },
    receive(e: ProviderEvent) {
      switch (e.type) {
        case "session.started":
          return channel.notify({ type: "ready", model: e.session?.model || liveModel });
        case "session.output_audio.delta":
          return channel.audio(e.delta!);
        case "session.input_transcript.delta":
        case "session.output_transcript.delta":
          return channel.notify({ type: "caption", speaker: e.type === "session.input_transcript.delta" ? "You" : "Assistant", text: e.delta! });
        case "session.closed":
          return channel.fail("OpenAI ended the session.");
        case "response.event": {
          const event = e.event!;
          const id = e.delegation_id!;
          if (event.type === "response.output_item.done" && event.item?.type === "function_call") {
            const pending = calls.get(id) ?? [];
            pending.push(event.item);
            calls.set(id, pending);
          } else if (event.type === "response.completed" && calls.has(id)) {
            for (const call of calls.get(id)!) {
              channel.send({ type: "response.item.create", item: output(channel, call) });
            }
            calls.delete(id);
            channel.send({ type: "response.create" });
          } else if (event.type === "response.failed") {
            channel.fail(event.response?.error?.message || "OpenAI backend failed. Check OPENAI_BACKEND_MODEL.");
          } else if (event.type === "response.cancelled" || event.type === "response.incomplete") {
            calls.delete(id);
          }
        }
      }
    },
  };
}

function poly(key: string, channel: Channel) {
  return {
    url: "wss://api.studio.poly.ai/v1/realtime",
    headers: { "X-API-KEY": key },
    start() {}, // Wait for session.created before configuring the server-managed model.
    input: (audio: string) => ({ type: "input_audio_buffer.append", audio }),
    end: null,
    receive(e: ProviderEvent) {
      switch (e.type) {
        case "session.created":
          return channel.send({ type: "session.update", session: { instructions, tools: functions } });
        case "session.updated":
          return channel.notify({ type: "ready", model: e.session?.model || "Dialog-RSN-1" });
        case "input_audio_buffer.speech_started":
          return channel.notify({ type: "interrupt" });
        case "conversation.item.input_audio_transcription.completed":
          return channel.notify({ type: "caption", speaker: "You", text: e.transcript!, id: e.item_id });
        case "response.output_audio_transcript.delta":
          return channel.notify({ type: "caption", speaker: "Assistant", text: e.delta!, id: e.item_id });
        case "response.output_audio.delta":
          return channel.audio(e.delta!);
        case "response.function_call_arguments.done":
          channel.send({ type: "conversation.item.create", item: output(channel, e as ProviderEvent & Call) });
          return channel.send({ type: "response.create" });
        case "response.done":
          if (e.response?.status === "failed") {
            channel.fail(e.response.status_details?.error?.message || "PolyAI response failed.");
          }
      }
    },
  };
}

function gemini(key: string, channel: Channel, weatherDemo = false) {
  const simulation = weatherDemo ? weatherSimulation(channel.notify) : undefined;
  const speakers = new Map<string, "You" | "Assistant">();
  const headers = { "x-goog-api-key": key, "api-revision": "2026-05-20" };
  let id: string;
  return {
    url: "wss://generativelanguage.googleapis.com/v1beta/interactions/live",
    headers,
    // Use the Live Interactions SDK sequence: create with tools, then attach by ID.
    async prepare(request: (url: string, init: RequestInit) => Promise<Response>, signal: AbortSignal) {
      const response = await request("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST", signal, redirect: "error",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          model: duplex, store: false,
          system_instruction: weatherDemo ? weatherDemoInstructions : instructions,
          tools: functions.map(tool => tool.name !== "get_weather" ? tool : {
            type: "function", name: "get_weather", description: "Get the current weather for a city.",
            parameters: {
              type: "object", properties: { location: { type: "string", description: "City name" } },
              required: ["location"],
            },
          }),
          generation_config: {
            thinking_level: "medium",
            speech_config: [{ voice: "Fola", language: "en-US" }],
            audio_config: { input_stream: "audio/pcm;rate=16000" },
          },
        }),
      });
      const body = await response.json().catch(() => null) as { id?: string; error?: { message?: string } } | null;
      if (!response.ok || typeof body?.id !== "string" || !body.id) {
        throw new Error(body?.error?.message || "Could not create Gemini Live interaction (HTTP " + response.status + ").");
      }
      id = body.id;
    },
    start() {
      channel.send({ event_type: "interaction.connect", id });
    },
    input: (data: string) => ({ event_type: "input.audio.append", data }),
    end: { event_type: "interaction.complete" },
    dispose: () => simulation?.cancel(),
    receive(e: ProviderEvent) {
      switch (e.event_type) {
        case "interaction.connected":
          return channel.notify({ type: "ready", model: weatherDemo ? duplex + " · Weather simulation enabled" : duplex });
        case "interaction.status_update":
          if (e.status === "failed" || e.status === "cancelled") {
            return channel.fail(e.error?.message || e.message || "Gemini interaction " + e.status + ".");
          }
          break;
        case "output.audio.append":
          return channel.audio(e.data!);
        case "output.transcript.start":
          if (e.source === "user") simulation?.start(e.transcript_id!);
          speakers.set(e.transcript_id!, e.source === "user" ? "You" : "Assistant");
          break;
        case "output.transcript.delta":
          if (e.text && e.transcription_type !== "interim") {
            simulation?.append(e.transcript_id!, e.text);
            channel.notify({ type: "caption", speaker: speakers.get(e.transcript_id!) ?? "Assistant", text: e.text, id: e.transcript_id });
          }
          break;
        case "output.transcript.stop":
          simulation?.stop(e.transcript_id!);
          speakers.delete(e.transcript_id!);
          break;
        case "function_call": {
          const call = e as ProviderEvent & Call;
          if (!call.call_id || !call.name) return channel.fail("Gemini sent a function call without a call ID or name.");
          if (call.name === "get_weather") simulation?.cancel();
          const result = execute(channel, call);
          return channel.send({ event_type: "function_result", call_id: call.call_id, name: call.name, result, is_error: "error" in result });
        }
        case "interaction.completed":
        case "interaction.cancelled":
        case "interaction.requires_reconnection":
          return channel.fail("Gemini ended this session. Reconnect to start a new one.");
      }
    },
  };
}

export const providers = { openai, poly, gemini };
