import type { IncomingMessage, ServerResponse } from "node:http";

export type AppTool = {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: object;
  /** What the agent reads: text, or data sent as JSON. An error's message reaches the agent as a failed call. */
  run: (args: any, options: { signal: AbortSignal }) => unknown;
};

export function agentHost(options: {
  /** Where chats are kept. */
  folder: string;
  /** The whole system prompt. */
  instructions: string;
  tools: AppTool[];
}): {
  handle(base: string, req: IncomingMessage, res: ServerResponse): Promise<void>;
  stop(): void;
};
