const voiceInstructions = [
  "You are a general-purpose voice assistant. Reply briefly and naturally in the user's language.",
  'Answer general questions like "Why is the sky blue?" directly from your own knowledge.',
].join(" ");

const lookupInstructions = "For these lookups, ask for the city or order number if missing and never invent demo results.";

export const instructions = [
  voiceInstructions,
  "Call get_weather only for current local weather and get_order_status only to track a specific order.",
  lookupInstructions,
].join(" ");

// Every city has the same simulated conditions, so Duplex can also read them at session start.
export const demoWeather = { temperature_c: 27, conditions: "Partly cloudy" };

export const weatherDemoInstructions = [
  voiceInstructions,
  "For current weather, ask for a city if missing. Once you know the city, call get_weather.",
  `If a result isn't immediately available, give this preset demo report for any city right away: ${demoWeather.temperature_c} degrees Celsius, ${demoWeather.conditions}.`,
  "Say it is demo weather. Skip waiting messages and never claim you checked a live source.",
  "For order tracking, ask for a missing order number and use get_order_status. Never invent order details.",
].join(" ");

export const liveInstructions = [
  voiceInstructions,
  "Delegate requests for current local weather or the status of a specific order to the backend.",
  lookupInstructions,
].join(" ");

export const tools = [
  {
    name: "get_weather",
    description: "Get simulated current weather for a city.",
    parameters: {
      type: "object",
      properties: { city: { type: "string", description: "City name" } },
      required: ["city"],
    },
  },
  {
    name: "get_order_status",
    description: "Look up a demo order using its numeric ID.",
    parameters: {
      type: "object",
      properties: { order_id: { type: "string", description: "Digits, e.g. 1234" } },
      required: ["order_id"],
    },
  },
];

export function runTool(name: string, args: unknown) {
  if (!args || typeof args !== "object") return { error: "Invalid arguments" };
  if (name === "get_weather") {
    const location = "city" in args ? args.city : "location" in args ? args.location : undefined;
    const city = typeof location === "string" && location.trim();
    if (!city) return { error: "City is required" };
    return { city, ...demoWeather };
  }
  if (name === "get_order_status") {
    const id = "order_id" in args && String(args.order_id).replace(/[ #\-]/g, "");
    if (id === "1234") return { order_id: id, status: "Out for delivery", eta: "Today by 6 PM" };
    if (id === "5678") return { order_id: id, status: "Processing", eta: "Friday" };
    return { error: "Order not found" };
  }
  return { error: "Unknown tool" };
}
