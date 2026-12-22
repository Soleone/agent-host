// Claude Code's stream-json as Pi's RPC records, so the page reads one format.

const update = event => ({ type: 'message_update', assistantMessageEvent: event });

/** Claude Code names the app's tools mcp__app__<name>. */
const toolName = name => name.replace(/^mcp__app__/, '');

export function claudeProtocol(effort) {
  /** The reply being streamed, as Pi parts, and the index of the block streaming now. */
  let parts = [];
  let block = 0;
  /** Results of tools that finished while the reply calling them was still streaming; undefined between replies. */
  let waiting;
  /** Stop was clicked, so the run ending early isn't an error. */
  let aborted = false;

  /** Pi's stream events for one of the Messages API's. */
  function stream(event) {
    const contentIndex = event.index;
    switch (event.type) {
      case 'message_start':
        parts = [];
        block = 0;
        waiting = [];
        return [{ type: 'message_start', message: { role: 'assistant', content: [] } }];
      case 'content_block_start': {
        block = contentIndex;
        const { type, id, name } = event.content_block;
        if (type === 'text') return [update({ type: 'text_start', contentIndex })];
        if (type === 'thinking') return [update({ type: 'thinking_start', contentIndex })];
        if (type === 'tool_use') return [update({ type: 'toolcall_start', contentIndex, id, toolName: toolName(name) })];
        return [];
      }
      case 'content_block_delta':
        if (event.delta.type !== 'text_delta') return [];
        return [update({ type: 'text_delta', contentIndex, delta: event.delta.text })];
      case 'message_stop': {
        const results = waiting;
        waiting = undefined;
        return [{ type: 'message_end', message: { role: 'assistant', content: parts } }, ...results];
      }
      default:
        return [];
    }
  }

  return {
    /** What to write to Claude Code for one of Pi's commands, and what the page hears right away. */
    command(record) {
      if (record.type === 'prompt') {
        aborted = false;
        return { write: [userMessage(record.message, record.images)], emit: [{ type: 'agent_start' }] };
      }
      if (record.type === 'abort') {
        aborted = true;
        return { write: [{ type: 'control_request', request_id: 'abort', request: { subtype: 'interrupt' } }], emit: [] };
      }
      return { write: [], emit: [] };
    },

    /** What the page hears for one of Claude Code's records. */
    record(record) {
      switch (record.type) {
        case 'system':
          if (record.subtype !== 'init') return [];
          return [{ type: 'response', command: 'get_state', success: true, data: { model: { name: record.model }, thinkingLevel: effort ?? 'default' } }];
        case 'stream_event':
          return stream(record.event);
        // One record per finished block, before the stream says the block stopped.
        case 'assistant':
          return record.message.content.flatMap(each => {
            const piece = part(each);
            while (parts.length <= block) parts.push({ type: 'thinking' });
            parts[block] = piece;
            return piece.type === 'toolCall' ? [update({ type: 'toolcall_end', contentIndex: block, toolCall: piece })] : [];
          });
        case 'user': {
          const heard = userMessages(record.message.content).flatMap(message => [{ type: 'message_start', message }, { type: 'message_end', message }]);
          if (!waiting) return heard;
          waiting.push(...heard);
          return [];
        }
        case 'result': {
          const settled = { type: 'agent_settled' };
          // A reply that was stopped has no message_stop.
          waiting = undefined;
          if (!record.is_error || aborted) return [settled];
          const error = record.result ?? record.errors?.join('; ') ?? 'Claude Code failed';
          return [{ type: 'response', command: 'prompt', success: false, error }, settled];
        }
        default:
          return [];
      }
    },
  };
}

function userMessage(message, images) {
  const content = images.length
    ? [...(message ? [{ type: 'text', text: message }] : []),
      ...images.map(({ data, mimeType }) => ({ type: 'image', source: { type: 'base64', media_type: mimeType, data } }))]
    : message;
  return { type: 'user', message: { role: 'user', content } };
}

/** One block of an assistant message as a Pi part. Thinking isn't shown, but keeps its place in the message. */
function part(block) {
  if (block.type === 'text') return { type: 'text', text: block.text };
  if (block.type === 'tool_use') return { type: 'toolCall', id: block.id, name: toolName(block.name), arguments: block.input };
  return { type: 'thinking' };
}

/** A user message as Pi messages: the prompt, or the results of the tools the reply called. */
function userMessages(content) {
  if (typeof content === 'string') return [{ role: 'user', content }];
  const results = content.filter(block => block.type === 'tool_result');
  if (results.length) {
    return results.map(({ tool_use_id, content: output, is_error }) => ({
      role: 'toolResult',
      toolCallId: tool_use_id,
      content: [{ type: 'text', text: typeof output === 'string' ? output : (output ?? []).flatMap(block => block.text ?? []).join('\n') }],
      isError: is_error === true,
    }));
  }
  // What Claude Code adds to its own history when Stop is clicked.
  if (content.every(block => block.text?.startsWith('[Request interrupted'))) return [];
  return [{ role: 'user', content: content.map(block => block.type === 'image'
    ? { type: 'image', data: block.source.data, mimeType: block.source.media_type }
    : { type: 'text', text: block.text ?? '' }) }];
}
