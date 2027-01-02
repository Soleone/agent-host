import type { ChildProcess, SpawnOptions } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AgentChat, AgentEngine, AgentSettings } from "./client.js";

export const engineList: { agent: string; label: string }[];

export type ProbedModel = {
  id: string;
  resolvedId?: string;
  label: string;
  provider?: string;
  efforts: string[];
  vision: boolean;
  contextWindow?: number;
  scoped?: boolean;
};

/** Probes one engine's CLI directly and returns full model metadata, without chat filtering or caching. */
export function probeEngineModels(agent: string, options?: { executable?: string }): Promise<ProbedModel[]>;

/** Parses `agy models` output into grouped base models with their supported efforts. */
export function parseAgyModels(output: string): { id: string; label: string; efforts: string[] }[];

/** Starts a CLI by name, unwrapping npm/pnpm .cmd shims on Windows. */
export function launch(command: string, args: string[], options?: SpawnOptions): ChildProcess;

/** Resolves a Windows command or .cmd shim on `path` into `[executable, ...args]`. */
export function windowsCommand(command: string, path?: string): string[];

/** Each agent with its models, served from a shared disk cache and refreshed in the background when stale. */
export function loadModels(options?: {
  refresh?: boolean;
  onUpdate?: (engines: AgentEngine[]) => void;
}): Promise<AgentEngine[]>;

export type AppToolOptions = {
  /** Aborts when the agent no longer waits for the answer. */
  signal: AbortSignal;
  /** Sends JSON data to `watch`'s `onEvent` on every open page, like what the tool changed. */
  notify: (event: unknown) => void;
};

/** Return native MCP blocks from a tool. Image data is base64 without a URL prefix. */
export function toolContent(content: (
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
)[]): unknown;

export type AppTool = {
  name: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: object;
  /** MCP hints for clients that distinguish read-only tools. */
  annotations?: { readOnlyHint?: boolean; openWorldHint?: boolean };
  /** What the agent reads: text, or data sent as JSON, or toolContent blocks. An error's message reaches the agent as a failed call. */
  run: (args: any, options: AppToolOptions) => unknown;
};

/**
 * The chats behind `agentHost`, for an app that starts the agents its own way and has its own routes. Nothing limits the
 * agent here: it can do whatever the arguments from `start` let it.
 */
export function agentChats(options: {
  /** Where chats are kept: `chats.json` and `chats/`. */
  folder: string;
  /** What a new chat starts with. Left out, the settings of the last `configure`. */
  settings?: AgentSettings;
  /** Called each time a chat's agent starts. The agent has a session named `sessionId ?? id` to resume once `prompted`. */
  start(chat: AgentChat & { prompted: boolean; sessionId?: string }): {
    /** Claude Code and Antigravity must stream JSON both ways, and Pi must run in RPC mode. */
    args: string[];
    /** The effort in `args`, which Claude Code doesn't report back. */
    effort?: string;
    /** Optional engine-specific options passed to the engine protocol (e.g. Codex). */
    protocolOptions?: Record<string, unknown>;
    options: Pick<SpawnOptions, "cwd" | "env">;
  };
}): {
  prompt(message: string, images?: { data: string; mimeType: string }[]): void;
  abort(): void;
  /** The answer to one of the page's `dialogs`. */
  answer(reply: { id: string } & ({ value: string } | { confirmed: boolean } | { cancelled: true })): void;
  open(id: string): void;
  fresh(): void;
  configure(settings: AgentSettings): void;
  /** Streams the current chat to a page, as records for the client's `applyRecord`. */
  listen(res: ServerResponse): void;
  broadcast(record: { type: string }): void;
  running(): boolean;
  stop(): void;
};

/** Chats with an agent that can only use the app's `tools`. */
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
