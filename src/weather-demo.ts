import type { Notice } from "./protocol";
import { runTool } from "./tools";

// Deliberately narrow. Only simulate the demo's English, city-specific requests.
export function weatherCity(transcript: string) {
  const text = transcript.trim().replace(/[.?!,]+$/, "").replace(/\s+/g, " ");
  const match = text.match(/^(?:(?:instead|hey|please|can you|could you|tell me|check|what is|what's|what’s|how is|how's|how’s|the|current)\s+)*(?:weather|temperature) (?:like )?(?:in|for|at) (.+)$/i);
  if (!match) return;
  const city = match[1]!.replace(/(?:,? (?:right now|today|now|please|currently))+$/i, "");
  if (/\b(?:tomorrow|yesterday|next|last|this|my|your|here|and|or)\b/i.test(city)) return;
  if (/^[\p{L}\p{M}'’-]+(?: [\p{L}\p{M}'’-]+){0,3}$/u.test(city)) return city;
}

export function weatherSimulation(notify: (notice: Notice) => void) {
  let transcript = "";
  let active: string | undefined;
  let pending: ReturnType<typeof setTimeout> | undefined;

  function cancel() {
    clearTimeout(pending);
    active = undefined;
    transcript = "";
  }

  return {
    start(id: string) {
      cancel();
      active = id;
    },
    append(id: string, text: string) {
      if (id === active) transcript += text;
    },
    stop(id: string) {
      if (id !== active) return;
      const location = weatherCity(transcript);
      cancel();
      if (!location) return;
      // Give Duplex time to issue a real call. Never send an unsolicited result upstream.
      pending = setTimeout(() => {
        const args = { location };
        notify({ type: "simulated_tool", name: "get_weather", args, result: runTool("get_weather", args) });
      }, 1500);
    },
    cancel,
  };
}
