export type AgentPart =
  | { type: "text"; text: string }
  | { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> }
  | { type: "image"; data: string; mimeType: string }
  | { type: "thinking" };

/** Pi's messages, reduced to the fields a page reads. `timestamp` is in milliseconds; older chats have none. */
export type AgentEntry = { timestamp?: number } & (
  | { role: "user"; content: string | AgentPart[] }
  | {
      role: "assistant"; content: AgentPart[]; stopReason?: string; errorMessage?: string;
      /** Only Pi reports these. */
      provider?: string; model?: string; usage?: { totalTokens: number };
    }
  | { role: "toolResult"; toolCallId: string; content: AgentPart[]; isError: boolean }
);

/** Leaving out `model` or `effort` uses the agent's own default. */
export type AgentSettings = { agent: string; model?: string; effort?: string };

export type AgentChat = { id: string; title: string; lastActive: number; settings: AgentSettings };

/** A question from one of Pi's extensions; Pi waits for the answer, or its timeout. */
export type AgentDialog =
  | { id: string; method: "select"; title: string; options: string[] }
  | { id: string; method: "confirm"; title: string; message?: string }
  | { id: string; method: "input"; title: string; placeholder?: string }
  | { id: string; method: "editor"; title: string; prefill?: string };

export type AgentState = {
  chats: AgentChat[];
  current?: string;
  /** The current chat's settings, or a new chat's when none is open. */
  settings: AgentSettings;
  messages: AgentEntry[];
  busy: boolean;
  /** Unanswered questions from Pi's extensions, oldest first. Only a chat started with extensions has any. */
  dialogs: AgentDialog[];
  error?: string;
  /** The model the agent says it runs. */
  model?: { name: string; thinking: string };
  /** Updated when a background model refresh finishes. */
  engines?: AgentEngine[];
};

export type AgentEngine = {
  agent: string;
  label: string;
  models: { id: string; label: string; efforts: string[]; contextWindow?: number; scoped?: boolean }[];
  /** Why this agent can't be used, like not being installed. */
  error?: string;
};

export const emptyAgent: AgentState;

export function applyRecord(state: AgentState, record: { type: string }): AgentState;

export function agentClient(base: string): {
  /** `onEvent` gets what the app's tools send with `notify`. */
  watch(onState: (state: AgentState) => void, onEvent?: (event: any) => void): () => void;
  prompt(message: string, images: { data: string; mimeType: string }[]): Promise<unknown>;
  abort(): Promise<unknown>;
  open(id: string): Promise<unknown>;
  fresh(): Promise<unknown>;
  configure(settings: AgentSettings): Promise<unknown>;
  models(refresh?: boolean): Promise<AgentEngine[]>;
};
