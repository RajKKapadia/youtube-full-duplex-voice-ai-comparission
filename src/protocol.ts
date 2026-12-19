export type Model = {
  id: "openai" | "poly" | "gemini";
  label: string;
  inputRate: number;
  keyName: string;
  configured: boolean;
};

export type Notice =
  | { type: "ready"; model: string }
  | { type: "interrupt" }
  | { type: "error"; message: string }
  | { type: "caption"; speaker: "You" | "Assistant"; text: string; id?: string }
  | { type: "tool" | "simulated_tool"; name: string; args: unknown; result: unknown };
