export type AgentPart =
  | { type: "text"; text: string }
  | { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> }
  | { type: "image"; data: string; mimeType: string }
  | { type: "thinking" };

/** Pi's messages, reduced to the fields a page reads. */
export type AgentEntry =
  | { role: "user"; content: string | AgentPart[] }
  | { role: "assistant"; content: AgentPart[]; stopReason?: string; errorMessage?: string }
  | { role: "toolResult"; toolCallId: string; content: AgentPart[]; isError: boolean };

/** Leaving out `model` or `effort` uses the agent's own default. */
export type AgentSettings = { agent: string; model?: string; effort?: string };

export type AgentChat = { id: string; title: string; lastActive: number; settings: AgentSettings };

export type AgentState = {
  chats: AgentChat[];
  current?: string;
  /** The current chat's settings, or a new chat's when none is open. */
  settings: AgentSettings;
  messages: AgentEntry[];
  busy: boolean;
  error?: string;
  /** The model the agent says it runs. */
  model?: { name: string; thinking: string };
};

export type AgentEngine = {
  agent: string;
  label: string;
  models: { id: string; label: string; efforts: string[] }[];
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
  models(): Promise<AgentEngine[]>;
};
