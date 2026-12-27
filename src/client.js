/** What a page knows before the server has answered. */
export const emptyAgent = { chats: [], current: undefined, settings: { agent: 'claude' }, messages: [], busy: false, dialogs: [], error: undefined, model: undefined, engines: undefined };

/** Pi's questions that need an answer; its notifications and status lines don't. */
const dialogs = ['select', 'confirm', 'input', 'editor'];

/** The state after one of the server's records: Pi's RPC records, plus `chats`, `reset`, `exit` and `extension_ui_answered`. */
export function applyRecord(state, record) {
  const { messages } = state;
  switch (record.type) {
    case 'chats':
      return { ...state, chats: record.chats, current: record.current, settings: record.settings };
    case 'models':
      return { ...state, engines: record.engines };
    case 'reset':
      return { ...state, messages: [], busy: false, dialogs: [], error: undefined, model: undefined };
    case 'agent_start':
      return { ...state, busy: true, error: undefined };
    case 'agent_settled':
      // Pi gives up on a question when the run ends.
      return { ...state, busy: false, dialogs: [] };
    case 'extension_ui_request':
      return dialogs.includes(record.method) ? { ...state, dialogs: [...state.dialogs, record] } : state;
    case 'extension_ui_answered':
      return { ...state, dialogs: state.dialogs.filter(({ id }) => id !== record.id) };
    case 'exit':
      // Restarting an agent that failed doesn't hide why.
      return { ...state, busy: false, dialogs: [], error: record.error ?? state.error };
    case 'message_start':
      return { ...state, messages: [...messages, record.message] };
    case 'message_end':
      return { ...state, messages: [...messages.slice(0, -1), record.message] };
    case 'message_update': {
      const last = messages.at(-1);
      if (last?.role !== 'assistant') return state;
      return { ...state, messages: [...messages.slice(0, -1), { ...last, content: stream(last.content, record.assistantMessageEvent) }] };
    }
    case 'response':
      if (!record.success) return { ...state, error: record.error, busy: state.busy && record.command !== 'prompt' };
      if (record.command === 'get_state' && record.data.model) {
        return { ...state, model: { name: record.data.model.name, thinking: record.data.thinkingLevel } };
      }
      return state;
    default:
      return state;
  }
}

/** Builds the streaming reply from Pi's deltas; `message_end` then replaces it with the final one. */
function stream(content, event) {
  const next = [...content];
  const index = event.contentIndex;
  if (event.type === 'text_start') next[index] = { type: 'text', text: '' };
  else if (event.type === 'thinking_start') next[index] = { type: 'thinking' };
  else if (event.type === 'text_delta') next[index] = { type: 'text', text: (next[index]?.text ?? '') + event.delta };
  else if (event.type === 'toolcall_start') next[index] = { type: 'toolCall', id: event.id, name: event.toolName, arguments: {} };
  else if (event.type === 'toolcall_end') next[index] = event.toolCall;
  return next;
}

/** The agent a server runs under `base`, like "/api/agent/". */
export function agentClient(base) {
  async function call(method, action, body) {
    const response = await fetch(base + action, {
      method, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
  }
  return {
    /** Follows the current chat, and what the app's tools send, until the returned function is called. */
    watch(onState, onEvent) {
      let state = emptyAgent;
      const events = new EventSource(`${base}events`);
      // The server sends everything again after a reconnect.
      events.onopen = () => { state = applyRecord(state, { type: 'reset' }); };
      events.onmessage = ({ data }) => {
        const record = JSON.parse(data);
        if (record.type === 'app') onEvent?.(record.event);
        else onState(state = applyRecord(state, record));
      };
      return () => events.close();
    },
    prompt: (message, images) => call('POST', 'prompt', { message, images }),
    abort: () => call('POST', 'abort', {}),
    open: id => call('POST', 'open', { id }),
    fresh: () => call('POST', 'new', {}),
    configure: settings => call('POST', 'settings', settings),
    models: (refresh = false) => call('GET', refresh ? 'models?refresh=1' : 'models'),
  };
}
