import type { IncomingMessage, ServerResponse } from "node:http";

export type AppToolOptions = {
  /** Aborts when the agent no longer waits for the answer. */
  signal: AbortSignal;
  /** Sends JSON data to `watch`'s `onEvent` on every open page, like what the tool changed. */
  notify: (event: unknown) => void;
};

export type AppTool = {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: object;
  /** What the agent reads: text, or data sent as JSON. An error's message reaches the agent as a failed call. */
  run: (args: any, options: AppToolOptions) => unknown;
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
