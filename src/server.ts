import { models } from "./providers";
import { connect, type Client } from "./relay";

const port = Number(process.env.PORT || 3000);
const origins = ["http://localhost:" + port, "http://127.0.0.1:" + port];

export async function assets() {
  const build = await Bun.build({
    entrypoints: ["./src/client.ts", "./src/microphone.ts"],
    target: "browser",
  });
  if (!build.success) throw new AggregateError(build.logs, "Browser build failed");
  const files = new Map<string, Blob>([["/", Bun.file("src/index.html")]]);
  for (const file of build.outputs) files.set("/" + file.path.split("/").pop(), file);
  return files;
}

export function app(files: Map<string, Blob>) {
  return {
    port,
    hostname: "127.0.0.1",
    fetch(req: Request, server: Bun.Server<Client["data"]>) {
      const url = new URL(req.url);
      if (!origins.includes(url.origin)) return new Response("Invalid host", { status: 403 });
      if (url.pathname === "/models") return Response.json(models);
      if (url.pathname === "/voice") {
        if (req.headers.get("origin") !== url.origin) return new Response("Invalid origin", { status: 403 });
        const model = models.find(m => m.id === url.searchParams.get("model"));
        if (!model?.configured) return new Response("Model unavailable", { status: 400 });
        const weatherDemo = model.id === "gemini" && url.searchParams.get("weatherDemo") === "1";
        if (server.upgrade(req, { data: { model, weatherDemo } })) return;
        return new Response("WebSocket required", { status: 426 });
      }
      const file = files.get(url.pathname);
      if (!file) return new Response("Not found", { status: 404 });
      return new Response(file, { headers: {
        "Content-Type": url.pathname === "/" ? "text/html; charset=utf-8" : "text/javascript",
        "Cache-Control": "no-store",
        "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' ws://localhost:" + port + " ws://127.0.0.1:" + port + "; frame-ancestors 'none'",
      } });
    },
    websocket: {
      data: {} as Client["data"],
      maxPayloadLength: 1024,
      open(ws: Client) {
        try {
          ws.data.relay = connect(ws, process.env[ws.data.model.keyName]!.trim());
        } catch {
          ws.send(JSON.stringify({ type: "error", message: "Could not start the model connection." }));
          ws.close();
        }
      },
      message(ws: Client, message: string | Buffer) { ws.data.relay?.input(message); },
      close(ws: Client) {
        const relay = ws.data.relay;
        relay?.close();
        if (relay?.geminiStats) console.info("Gemini Live session", JSON.stringify(relay.geminiStats));
      },
    },
  };
}

if (import.meta.main) {
  const server = Bun.serve(app(await assets()));
  console.log("Voice comparison running at " + server.url);
}
