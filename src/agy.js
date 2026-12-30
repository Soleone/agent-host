// Antigravity CLI's stream-json as Pi's RPC records, so the page reads one format.

const update = event => ({ type: 'message_update', assistantMessageEvent: event });

/** Antigravity names MCP tools mcp_<server>_<tool>. */
const toolName = name => name.replace(/^mcp__?app__?/, '');

/** Newer versions call every MCP tool through call_mcp_tool; the page wants the app's tool inside it. */
function callOf({ name, parameters = {} }) {
  if (name === 'call_mcp_tool' && parameters.ToolName) return { name: parameters.ToolName, arguments: parameters.Arguments ?? {} };
  return { name: toolName(name), arguments: parameters };
}

export function agyProtocol(effort) {
  /** The step_index of the assistant text or tool step currently streaming. */
  let textStep;
  let text = '';
  let toolStep;
  /** Stop was clicked, so the run ending early isn't an error. */
  let aborted = false;

  function flushText() {
    if (textStep === undefined) return [];
    const ended = [{ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text }] } }];
    textStep = undefined;
    text = '';
    return ended;
  }

  function stepUpdate(step) {
    if (step.step_type === 'agent_response') {
      const heard = [];
      if (step.text_delta) {
        if (textStep !== step.step_index) {
          heard.push(...flushText(), { type: 'message_start', message: { role: 'assistant', content: [] } }, update({ type: 'text_start', contentIndex: 0 }));
          textStep = step.step_index;
          text = '';
        }
        text += step.text_delta;
        heard.push(update({ type: 'text_delta', contentIndex: 0, delta: step.text_delta }));
      }
      if (step.state === 'DONE') heard.push(...flushText());
      return heard;
    }

    if (step.step_type === 'tool') {
      const info = step.tool_info ?? {};
      const { name, arguments: args } = callOf({ ...info, name: info.name ?? step.tool_name ?? 'tool' });
      const id = `step-${step.step_index}`;
      const heard = [];
      if (step.state === 'ACTIVE') {
        if (toolStep !== step.step_index) {
          heard.push(...flushText(), { type: 'message_start', message: { role: 'assistant', content: [] } },
            update({ type: 'toolcall_start', contentIndex: 0, id, toolName: name }));
          toolStep = step.step_index;
        }
        return heard;
      }
      if (step.state === 'DONE' || step.state === 'ERROR') {
        if (toolStep !== step.step_index) {
          heard.push(...flushText(), { type: 'message_start', message: { role: 'assistant', content: [] } });
        }
        toolStep = undefined;
        const call = { type: 'toolCall', id, name, arguments: args };
        const isError = Boolean(info.error);
        const output = isError
          ? info.error.message ?? JSON.stringify(info.error)
          : typeof info.output === 'string' ? info.output : JSON.stringify(info.output ?? '');
        const result = { role: 'toolResult', toolCallId: id, content: [{ type: 'text', text: output }], isError };
        heard.push(
          { type: 'message_end', message: { role: 'assistant', content: [call] } },
          { type: 'message_start', message: result },
          { type: 'message_end', message: result },
        );
        return heard;
      }
    }

    return [];
  }

  return {
    /** What to write to Antigravity for one of Pi's commands, and what the page hears right away. */
    command(record) {
      if (record.type === 'prompt') {
        if (record.images?.length) {
          return { write: [], emit: [{ type: 'response', command: 'prompt', success: false, error: 'Antigravity does not support image attachments yet' }] };
        }
        aborted = false;
        const user = { role: 'user', content: record.message };
        return {
          write: [{ event: 'user', message: { content: record.message } }],
          emit: [{ type: 'agent_start' }, { type: 'message_start', message: user }, { type: 'message_end', message: user }],
        };
      }
      if (record.type === 'abort') {
        aborted = true;
        return { write: [], emit: [], signal: 'SIGINT' };
      }
      return { write: [], emit: [] };
    },

    /** What the page hears for one of Antigravity's stream-json records. */
    record(record) {
      if (record.event === 'init') {
        return {
          write: [],
          sessionId: record.conversation_id,
          emit: [{ type: 'response', command: 'get_state', success: true, data: { model: { name: record.init?.model ?? 'Antigravity' }, thinkingLevel: effort ?? 'default' } }],
        };
      }
      if (record.event === 'step_update') {
        return { write: [], emit: stepUpdate(record.step_update ?? {}) };
      }
      if (record.event === 'result') {
        const res = record.result ?? {};
        const settled = { type: 'agent_settled' };
        const heard = flushText();
        toolStep = undefined;
        if (res.status === 'SUCCESS' || aborted || res.status === 'INTERRUPTED' || res.status === 'CANCELED') {
          return { write: [], emit: [...heard, settled] };
        }
        return { write: [], emit: [...heard, { type: 'response', command: 'prompt', success: false, error: res.error ?? 'Antigravity failed' }, settled] };
      }
      return { write: [], emit: [] };
    },
  };
}
