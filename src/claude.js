// Claude Code's stream-json as Pi's RPC records, so the page reads one format.

const update = event => ({ type: 'message_update', assistantMessageEvent: event });

/** Claude Code's own tools by Pi's names for them, for an app that turns them on. */
const builtIn = { Bash: 'bash', Read: 'read', Edit: 'edit', MultiEdit: 'edit', NotebookEdit: 'edit', Write: 'write', Grep: 'grep',
  Glob: 'find', AskUserQuestion: 'ask_user' };

/** Claude Code names the app's tools mcp__app__<name>. */
const toolName = name => builtIn[name] ?? name.replace(/^mcp__app__/, '');

export function claudeProtocol(effort) {
  /** The reply being streamed, as Pi parts, and the index of the block streaming now. */
  let parts = [];
  let block = 0;
  /** Results of tools that finished while the reply calling them was still streaming; undefined between replies. */
  let waiting;
  /** Stop was clicked, so the run ending early isn't an error. */
  let aborted = false;
  /** The AskUserQuestion call that ends this turn: its refusal is how it stops, not a failure. */
  let question;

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
        if (type === 'tool_use' || type === 'server_tool_use') return [update({ type: 'toolcall_start', contentIndex, id, toolName: toolName(name) })];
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

  /** What the page hears for one of Claude Code's records. */
  function translate(record) {
    // Subagents' work stays inside the tool call that started them.
    if (record.parent_tool_use_id) return [];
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
          if (piece.name === 'ask_user') question = piece.id;
          while (parts.length <= block) parts.push({ type: 'thinking' });
          parts[block] = piece;
          return piece.type === 'toolCall' ? [update({ type: 'toolcall_end', contentIndex: block, toolCall: piece })] : [];
        });
      case 'user': {
        const heard = userMessages(record.message.content, question).flatMap(message => [{ type: 'message_start', message }, { type: 'message_end', message }]);
        if (!waiting) return heard;
        waiting.push(...heard);
        return [];
      }
      case 'result': {
        const settled = { type: 'agent_settled' };
        // The result aggregates the whole prompt, including tool round trips. A streamed
        // content block may repeat the same usage, so never sum those blocks.
        const usage = record.usage;
        if (usage) {
          const counts = [usage.input_tokens, usage.output_tokens,
            usage.cache_creation_input_tokens ?? 0, usage.cache_read_input_tokens ?? 0];
          if (counts.every(n => Number.isSafeInteger(n) && n >= 0)) {
            const [inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens] = counts;
            settled.usage = { inputTokens, outputTokens, cacheWriteTokens, cacheReadTokens,
              totalTokens: counts.reduce((sum, count) => sum + count, 0) };
          }
        }
        if (Number.isFinite(record.total_cost_usd) && record.total_cost_usd >= 0)
          settled.estimatedCostUsd = record.total_cost_usd;
        // A reply that was stopped has no message_stop.
        waiting = undefined;
        if (!record.is_error || aborted || question) return [settled];
        const error = record.result ?? record.errors?.join('; ') ?? 'Claude Code failed';
        return [{ type: 'response', command: 'prompt', success: false, error }, settled];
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
        question = undefined;
        return { write: [userMessage(record.message, record.images)], emit: [{ type: 'agent_start' }] };
      }
      if (record.type === 'abort') {
        aborted = true;
        return { write: [{ type: 'control_request', request_id: 'abort', request: { subtype: 'interrupt' } }], emit: [] };
      }
      return { write: [], emit: [] };
    },

    /** What to write back to Claude Code for one of its records, and what the page hears. */
    record(record) {
      if (record.type === 'control_request') return { write: [permit(record)], emit: [] };
      return { write: [], emit: translate(record) };
    },
  };
}

/** Only reaches an app that lets Claude Code ask it (`--permission-prompt-tool stdio`): a question ends the turn, any other tool may run. */
function permit({ request_id, request }) {
  const response = request.tool_name === 'AskUserQuestion'
    ? { behavior: 'deny', message: 'Shown to the user as buttons. Their answer comes as their next message.', interrupt: true }
    : { behavior: 'allow', updatedInput: request.input };
  return { type: 'control_response', response: { subtype: 'success', request_id, response } };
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
  if (block.type === 'tool_use' || block.type === 'server_tool_use') {
    return { type: 'toolCall', id: block.id, name: toolName(block.name), arguments: toolArguments(block.name, block.input ?? {}) };
  }
  return { type: 'thinking' };
}

function toolArguments(name, input) {
  if (name === 'AskUserQuestion') return card(input);
  // Pi's tools take `path` where Claude Code's take `file_path`.
  const path = input.file_path ?? input.notebook_path;
  return path === undefined ? input : { ...input, path };
}

const recommended = / *\(Recommended\)$/;
const isRecommended = ({ label }) => recommended.test(label);
const plain = ({ label }) => label.replace(recommended, '');

/**
 * AskUserQuestion's questions as one ask_user card: the first single choice as buttons with the recommended one first,
 * multi-select options as checkboxes, and other questions in the text, for the user to answer by typing.
 */
function card({ questions = [] }) {
  const choice = questions.find(each => !each.multiSelect) ?? questions[0];
  const rest = questions.filter(each => each !== choice);
  const options = choice?.options ?? [];
  return {
    question: [choice, ...rest.filter(each => !each.multiSelect)].flatMap(each => each?.question ?? []).join(' '),
    options: [...options.filter(isRecommended), ...options.filter(each => !isRecommended(each))]
      .map(each => ({ label: plain(each), description: each.description })),
    extras: rest.filter(each => each.multiSelect).flatMap(each => each.options ?? []).map(each => ({ label: plain(each) })),
  };
}

/**
 * A user message as Pi messages: the prompt, or the results of the tools the reply called. The refusal of a `question` is
 * how it ends the turn, so it doesn't show as a failure.
 */
function userMessages(content, question) {
  if (typeof content === 'string') return [{ role: 'user', content }];
  const results = content.filter(block => block.type === 'tool_result');
  if (results.length) {
    return results.map(({ tool_use_id, content: output, is_error }) => ({
      role: 'toolResult',
      toolCallId: tool_use_id,
      content: [{ type: 'text', text: tool_use_id === question ? 'Shown to the user.' : resultText(output) }],
      isError: is_error === true && tool_use_id !== question,
    }));
  }
  // What Claude Code adds to its own history when Stop is clicked or a question ends the turn.
  if (content.every(block => block.text?.startsWith('[Request interrupted'))) return [];
  return [{ role: 'user', content: content.map(block => block.type === 'image'
    ? { type: 'image', data: block.source.data, mimeType: block.source.media_type }
    : { type: 'text', text: block.text ?? '' }) }];
}

function resultText(output) {
  return typeof output === 'string' ? output : (output ?? []).flatMap(block => block.text ?? []).join('\n');
}
