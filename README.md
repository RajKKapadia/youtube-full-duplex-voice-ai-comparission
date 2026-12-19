# Voice comparison

A local Bun + TypeScript page for trying one voice model at a time. The page streams microphone audio to a Bun WebSocket relay. Bun adds the selected provider's API key, forwards the audio, and runs two local demo tools. No database or separate frontend server is needed.

## Start

1. Run `bun install` with Bun 1.4 or newer.
2. If `.env` is missing, copy `.env.example` to `.env`. Fill in the key for each provider you want to test. You can start with just one.
3. Run `bun start` and open [http://127.0.0.1:3000](http://127.0.0.1:3000). Restart Bun after changing keys.
4. Pick a model, click **Connect**, allow microphone access, and wait for **Connected**. Use headphones if you hear an echo. Click **Disconnect** before switching models.

| Model | Key | How it works |
| --- | --- | --- |
| [OpenAI GPT-Live](https://developers.openai.com/api/docs/guides/live) | `OPENAI_API_KEY` | Defaults to `gpt-live-1.1`. [Delegated work](https://developers.openai.com/api/docs/guides/live-delegation) uses a separately billed Responses model, defaulting to `gpt-6-luna`. Both IDs are configurable in `.env`. |
| [PolyAI Dialog-RSN-1](https://docs.poly.ai/api-reference/dialog-rsn-1/reference) | `POLY_API_KEY` | Uses PolyAI's built-in speech output and server turn detection with barge-in. PolyAI controls the model revision. Check the connected line for the returned ID. |
| [Google Gemini Live Duplex 1](https://aistudio.google.com/docs/live-api/live-interactions) | `GEMINI_API_KEY` | Creates a `gemini-live-duplex-1` interaction with both tools over HTTPS, then attaches a WebSocket by ID. Uses Fola (en-US) and medium thinking. |

**Mute** sends silence and keeps the session active. **Disconnect** stops the microphone and ends the call. A connected session can incur charges while muted. Audio goes to the selected provider. The app keeps its log in the tab and clears it on the next connection. Keep this local server on loopback.

## Try the same prompts on each model

- “My name is Sam. What is a solar eclipse?” Then ask “What was my name?”
- “What’s the weather in Mumbai?” Expect a `get_weather` call returning 27 °C and partly cloudy. Every city gets the same demo conditions.
- “Where is order one two three four?” Expect `get_order_status` to return out for delivery by 6 PM. Try 5678 for processing or 9999 for a missing order.
- Ask for a long explanation and interrupt mid-sentence. Listen for how quickly the model reacts.

Look for the tool name, arguments, and result in the session log. Neither tool contacts an external service. The results are in [src/tools.ts](src/tools.ts).

**For a strict comparison**, uncheck **Simulate the weather tool if Gemini skips it** before connecting to Gemini. The checkbox is on by default for demos. With it enabled, Gemini gets the preset conditions in its starting instructions so it can speak the demo answer even if it skips the call.

For a direct English question like “What's the weather in Mumbai?”, the app waits 1.5 seconds after the user transcript ends. If no weather call arrives, it runs the local tool and logs **Simulated · get_weather**. This entry stays local and never counts as a Gemini call. A late native call still appears separately. The simulation needs a city in the question and does not handle order tracking.

## Development

`bun run dev` restarts Bun on server changes. Restart after editing browser files and refresh the page. Run `bun run typecheck` and `bun test` for offline checks of the browser build, PCM framing, routes, tools, and simulated provider exchanges. A live microphone and provider accounts are needed to evaluate real speech and latency.

### Check Gemini weather calls

For a baseline, start a fresh session and ask “What is the weather in Mumbai right now?” Then repeat while interrupting another response. Gemini uses `location` for the city. The log shows a tool result only when the model requests a function. The relay combines five 20 ms microphone frames per Gemini upload, adding up to 80 ms of buffering for this provider.

Run `bun tests/check-gemini.ts` for a direct Mumbai weather question. Add `--interrupt` to ask about an eclipse first and switch to weather when the assistant starts answering. Each run opens one live Gemini session using `GEMINI_API_KEY` and may incur charges. It uses local FFmpeg with the `flite` filter to synthesize speech. No browser or microphone is needed.

The default check requires a native `get_weather` call for Mumbai within 20 seconds. Check the assistant captions separately to see whether Gemini spoke the result. Run `bun tests/check-gemini.ts --demo` to test the checkbox behavior instead. It requires both a native or simulated Mumbai lookup and assistant captions containing 27 and partly cloudy. It reports which kind of call occurred.

After disconnecting, look in the Bun terminal for `Gemini Live session`. The summary counts incoming `functionCalls`, the subset inside event batches (`batchedCalls`), and replies sent over the socket (`resultsSent`). A `requiresAction` status alone contains no executable call. The counts exclude audio, transcripts and tool arguments.

`inputTokens` and `thoughtTokens` show the latest cumulative usage reported by Gemini. A value of `null` means the provider did not include that counter. A value of `0` means Gemini explicitly reported zero. These totals cover the session, so use a fresh connection to isolate a single question.
