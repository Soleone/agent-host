// Codex app-server JSON-RPC stdio as Pi's RPC records, so the page reads one format.

const update = event => ({ type: 'message_update', assistantMessageEvent: event });

function rpc(id, method, params) {
  return { jsonrpc: '2.0', id, method, params };
}

function mcpText(item) {
  if (item.error) return item.error.message ?? JSON.stringify(item.error);
  const content = item.result?.content ?? [];
  return content.flatMap(block => (typeof block === 'string' ? block : block?.text ?? [])).join('\n');
}

function toolOf(item) {
  if (item.type === 'mcpToolCall') {
    return {
      name: item.tool,
      arguments: item.arguments ?? {},
      text: mcpText(item),
      isError: Boolean(item.error) || item.status === 'failed',
    };
  }
  if (item.type === 'commandExecution') {
    return {
      name: 'bash',
      arguments: { command: item.command },
      text: item.aggregatedOutput ?? '',
      isError: (item.exitCode != null && item.exitCode !== 0) || item.status === 'failed',
    };
  }
  if (item.type === 'fileChange') {
    return {
      name: 'edit',
      arguments: { path: item.changes?.[0]?.path },
      text: item.aggregatedOutput ?? '',
      isError: (item.exitCode != null && item.exitCode !== 0) || item.status === 'failed',
    };
  }
  return undefined;
}

export function codexProtocol({ model, effort, instructions, developerInstructions, workspace, sessionId, sandbox = 'read-only' } = {}) {
  let nextId = 1;
  let openId;
  let opening;
  let threadId;
  let turnId;
  let pending;
  let activeTextId;
  let activeToolId;
  let aborted = false;

  function openThread(resume) {
    const id = nextId++;
    openId = id;
    opening = resume ? 'resume' : 'start';
    const instructionFields = developerInstructions !== undefined
      ? { developerInstructions }
      : instructions !== undefined ? { baseInstructions: instructions } : {};
    return resume
      ? rpc(id, 'thread/resume', { threadId: sessionId, cwd: workspace, model, approvalPolicy: 'never', sandbox })
      : rpc(id, 'thread/start', { cwd: workspace, model, ...instructionFields, approvalPolicy: 'never', sandbox });
  }

  function startTurn(prompt) {
    const input = [
      ...(prompt.message ? [{ type: 'text', text: prompt.message }] : []),
      ...(prompt.images ?? []).map(({ data, mimeType }) => ({ type: 'image', url: `data:${mimeType};base64,${data}` })),
    ];
    return rpc(nextId++, 'turn/start', {
      threadId,
      input,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    });
  }

  return {
    /** What to write to Codex app-server for one of Pi's commands, and what the page hears right away. */
    command(record) {
      if (record.type === 'get_state') {
        return {
          write: [rpc(nextId++, 'initialize', { clientInfo: { name: 'agent-host', version: '0.3.0' } })],
          emit: [],
        };
      }
      if (record.type === 'prompt') {
        aborted = false;
        const userContent = record.images?.length
          ? [...(record.message ? [{ type: 'text', text: record.message }] : []),
            ...record.images.map(({ data, mimeType }) => ({ type: 'image', data, mimeType }))]
          : record.message;
        const user = { role: 'user', content: userContent };
        const emit = [{ type: 'agent_start' }, { type: 'message_start', message: user }, { type: 'message_end', message: user }];
        if (threadId) return { write: [startTurn(record)], emit };
        pending = record;
        return { write: [], emit };
      }
      if (record.type === 'abort') {
        aborted = true;
        if (threadId && turnId) return { write: [rpc(nextId++, 'turn/interrupt', { threadId, turnId })], emit: [] };
        return { write: [], emit: [] };
      }
      return { write: [], emit: [] };
    },

    /** What to write back and what the page hears for one of Codex app-server's JSON-RPC records. */
    record(record) {
      if (record.method && record.id !== undefined) {
        return { write: [{ jsonrpc: '2.0', id: record.id, error: { code: -32601, message: 'not offered here' } }], emit: [] };
      }
      if (record.error) {
        if (record.id === openId && opening === 'resume') {
          return { write: [openThread(false)], emit: [] };
        }
        const message = record.error.message ?? 'Codex failed';
        return { write: [], emit: [{ type: 'response', command: 'prompt', success: false, error: message }, { type: 'agent_settled' }] };
      }
      if (record.id === 1 && record.result) {
        return { write: [{ jsonrpc: '2.0', method: 'initialized' }, openThread(Boolean(sessionId))], emit: [] };
      }
      if (record.id === openId && record.result?.thread?.id) {
        threadId = record.result.thread.id;
        openId = undefined;
        opening = undefined;
        const write = pending ? [startTurn(pending)] : [];
        pending = undefined;
        return {
          write,
          sessionId: threadId,
          emit: [{
            type: 'response',
            command: 'get_state',
            success: true,
            data: { model: { name: record.result.model ?? model ?? 'Codex' }, thinkingLevel: record.result.reasoningEffort ?? effort ?? 'default' },
          }],
        };
      }

      const { method, params = {} } = record;
      if (method === 'turn/started') {
        turnId = params.turn?.id;
        return { write: [], emit: [] };
      }
      if (method === 'item/started') {
        const item = params.item ?? {};
        if (item.type === 'agentMessage') {
          activeTextId = item.id;
          return { write: [], emit: [{ type: 'message_start', message: { role: 'assistant', content: [] } }, update({ type: 'text_start', contentIndex: 0 })] };
        }
        const tool = toolOf(item);
        if (tool) {
          activeToolId = item.id;
          return {
            write: [],
            emit: [
              { type: 'message_start', message: { role: 'assistant', content: [] } },
              update({ type: 'toolcall_start', contentIndex: 0, id: item.id, toolName: tool.name }),
            ],
          };
        }
        return { write: [], emit: [] };
      }
      if (method === 'item/agentMessage/delta') {
        const heard = [];
        if (activeTextId !== params.itemId) {
          activeTextId = params.itemId;
          heard.push({ type: 'message_start', message: { role: 'assistant', content: [] } }, update({ type: 'text_start', contentIndex: 0 }));
        }
        heard.push(update({ type: 'text_delta', contentIndex: 0, delta: params.delta ?? '' }));
        return { write: [], emit: heard };
      }
      if (method === 'item/completed') {
        const item = params.item ?? {};
        if (item.type === 'agentMessage') {
          const heard = [];
          if (activeTextId !== item.id) heard.push({ type: 'message_start', message: { role: 'assistant', content: [] } });
          activeTextId = undefined;
          heard.push({ type: 'message_end', message: { role: 'assistant', content: [{ type: 'text', text: item.text ?? '' }] } });
          return { write: [], emit: heard };
        }
        const tool = toolOf(item);
        if (tool) {
          const heard = [];
          if (activeToolId !== item.id) heard.push({ type: 'message_start', message: { role: 'assistant', content: [] } });
          activeToolId = undefined;
          const call = { type: 'toolCall', id: item.id, name: tool.name, arguments: tool.arguments };
          const result = {
            role: 'toolResult',
            toolCallId: item.id,
            content: [{ type: 'text', text: tool.text }],
            isError: tool.isError,
          };
          heard.push(
            { type: 'message_end', message: { role: 'assistant', content: [call] } },
            { type: 'message_start', message: result },
            { type: 'message_end', message: result },
          );
          return { write: [], emit: heard };
        }
        return { write: [], emit: [] };
      }
      if (method === 'turn/completed') {
        turnId = undefined;
        activeTextId = undefined;
        activeToolId = undefined;
        const turn = params.turn ?? {};
        const settled = { type: 'agent_settled' };
        if (turn.status === 'failed' && !aborted) {
          return { write: [], emit: [{ type: 'response', command: 'prompt', success: false, error: turn.error?.message ?? 'Codex failed' }, settled] };
        }
        return { write: [], emit: [settled] };
      }
      return { write: [], emit: [] };
    },
  };
}
