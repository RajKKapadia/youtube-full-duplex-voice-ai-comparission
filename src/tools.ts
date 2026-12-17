export const instructions = [
  "You are a voice assistant. Answer briefly and naturally in the user's language.",
  "Use get_weather for weather and get_order_status for orders.",
  "These tools return demo data. Ask for missing details and never invent tool results.",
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
    return { city, temperature_c: 27, conditions: "Partly cloudy" };
  }
  if (name === "get_order_status") {
    const id = "order_id" in args && String(args.order_id).replace(/[ #\-]/g, "");
    if (id === "1234") return { order_id: id, status: "Out for delivery", eta: "Today by 6 PM" };
    if (id === "5678") return { order_id: id, status: "Processing", eta: "Friday" };
    return { error: "Order not found" };
  }
  return { error: "Unknown tool" };
}
