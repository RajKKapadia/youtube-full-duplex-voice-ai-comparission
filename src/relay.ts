import type { ServerWebSocket } from "bun";
import { providers } from "./providers";
import type { Model, Notice } from "./protocol";

export type Client = ServerWebSocket<{ model: Model; weatherDemo?: boolean; relay?: ReturnType<typeof connect> }>;

// DOM typings omit Bun’s server-side WebSocket options.
const ServerSocket = WebSocket as unknown as new (url: string, options: Bun.WebSocketOptions) => WebSocket;

export function connect(client: Pick<Client, "send" | "close" | "data">, key: string,
  dial = (url: string, headers: HeadersInit) => new ServerSocket(url, { headers }),
  request: (url: string, init: RequestInit) => Promise<Response> = fetch) {
  let ready = false;
  let closed = false;
  const { model } = client.data;
  // Keep only counts, never audio, transcripts, arguments or credentials.
  const geminiStats = model.id === "gemini" ? {
    batches: 0, requiresAction: 0, functionCalls: 0, batchedCalls: 0, resultsSent: 0,
    inputTokens: null as number | null, thoughtTokens: null as number | null,
  } : undefined;
  const adapter = providers[model.id](key, {
    send, notify, fail,
    audio(base64) {
      const pcm = Buffer.from(base64, "base64");
      if (pcm.length % 2) return fail("Received an incomplete audio sample.");
      client.send(pcm);
    },
  }, client.data.weatherDemo);
  const setup = new AbortController();
  let socket: WebSocket | undefined;
  // Match the Live Interactions example's 100 ms PCM chunks, including silence.
  const chunk = model.id === "gemini" ? Buffer.alloc(model.inputRate / 10 * 2) : undefined;
  let offset = 0;
  const timeout = setTimeout(() => fail("Model connection timed out."), 20000);

  function send(event: object) {
    if (socket?.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify(event));
    if (geminiStats && "event_type" in event && event.event_type === "function_result") {
      geminiStats.resultsSent++;
    }
  }

  function notify(event: Notice) {
    if (event.type === "ready") {
      ready = true;
      clearTimeout(timeout);
    }
    client.send(JSON.stringify(event));
  }

  function close() {
    if (closed) return;
    closed = true;
    if ("dispose" in adapter) adapter.dispose();
    clearTimeout(timeout);
    setup.abort();
    if (!socket) return;
    if (ready && adapter.end && socket.readyState === WebSocket.OPEN) {
      send(adapter.end);
      // Give the provider a chance to finalize, without holding an abandoned session open.
      setTimeout(() => socket?.close(), 2000).unref();
    } else {
      socket.close();
    }
  }

  function fail(message: string) {
    if (closed) return;
    notify({ type: "error", message: message.replaceAll(key, "[redacted]") });
    close();
    client.close();
  }

  async function open() {
    if ("prepare" in adapter) await adapter.prepare(request, setup.signal);
    if (closed) return;
    const upstream = dial(adapter.url, adapter.headers);
    socket = upstream;
    upstream.binaryType = "arraybuffer";
    upstream.onopen = () => closed ? upstream.close() : adapter.start();
    upstream.onerror = () => fail("Cannot reach " + model.label + ". Check the network, " + model.keyName + " and model access.");
    upstream.onclose = event => fail(model.label + " disconnected (" + event.code + "). " + event.reason);
    upstream.onmessage = ({ data }) => {
      try {
        const frame = JSON.parse(typeof data === "string" ? data : new TextDecoder().decode(data));
        // Gemini Live can bundle several server events in one WebSocket frame.
        const batched = geminiStats && Array.isArray(frame.events);
        if (batched) geminiStats.batches++;
        for (const event of batched ? frame.events : [frame]) {
          const type = event.event_type ?? event.type;
          if (closed) {
            if (type === "session.closed" || type === "interaction.completed") upstream.close();
            continue;
          }
          if (type === "error" || type === "interaction.failed") {
            return fail(event.error?.message || event.message || "Provider rejected the request.");
          }
          if (geminiStats) {
            if (typeof event.event_type !== "string") return fail("Gemini returned a message without an event type.");
            if (type === "interaction.status_update") {
              if (event.status === "requires_action") geminiStats.requiresAction++;
              const usage = event.usage;
              if (typeof usage?.total_input_tokens === "number") geminiStats.inputTokens = usage.total_input_tokens;
              if (typeof usage?.total_thought_tokens === "number") geminiStats.thoughtTokens = usage.total_thought_tokens;
            }
            if (type === "function_call") {
              geminiStats.functionCalls++;
              if (batched) geminiStats.batchedCalls++;
            }
          }
          adapter.receive(event);
        }
      } catch {
        fail("Unexpected message from " + model.label + ".");
      }
    };
  }

  open().catch(error => fail(error instanceof Error ? error.message : "Model setup failed."));

  return {
    geminiStats,
    input(pcm: Buffer | string) {
      if (!ready || closed || !socket) return;
      if (typeof pcm === "string" || pcm.length !== model.inputRate / 50 * 2) {
        return fail("Expected 20 ms of PCM audio.");
      }
      if (socket.bufferedAmount > 128000) return fail("Upload stalled. Reconnect to resume.");
      if (chunk) {
        offset += pcm.copy(chunk, offset);
        if (offset < chunk.length) return;
        offset = 0;
      }
      send(adapter.input((chunk ?? pcm).toString("base64")));
    },
    close,
  };
}
