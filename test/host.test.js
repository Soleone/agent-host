import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, test } from 'node:test';
import { agyProtocol } from '../src/agy.js';
import { claudeProtocol } from '../src/claude.js';
import { applyRecord, emptyAgent } from '../src/client.js';
import { codexProtocol } from '../src/codex.js';
import { engines } from '../src/engines.js';
import { agentHost, engineList, loadModels, parseAgyModels, probeEngineModels } from '../src/host.js';
import { windowsCommand } from '../src/launch.js';

// Stands in for Claude Code: calls the app's search tool with the prompt and replies with what it returned.
const bin = mkdtempSync(join(tmpdir(), 'agent-host-bin-'));
writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
const say = record => console.log(JSON.stringify(record));
const event = value => say({ type: 'stream_event', event: value });
const block = (index, content, start) => {
  event({ type: 'content_block_start', index, content_block: start });
  say({ type: 'assistant', message: { content: [content] } });
  event({ type: 'content_block_stop', index });
};
const session = process.argv[process.argv.findIndex(arg => arg === '--resume' || arg === '--session-id')];
async function call(method, params) {
  const response = await fetch(process.env.AGENT_HOST_TOOLS, { method: 'POST',
    headers: { Authorization: 'Bearer ' + process.env.AGENT_HOST_TOKEN }, body: JSON.stringify({ id: 1, method, params }) });
  return (await response.json()).result;
}
require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
  const { type, message } = JSON.parse(line);
  if (type === 'control_request') return say({ type: 'result', is_error: true, result: 'interrupted' });
  say({ type: 'system', subtype: 'init', model: 'fake' });
  say({ type: 'user', message });
  if (message.content === 'crash') { console.error('out of memory'); process.exit(3); }
  if (message.content === 'wait') return;
  const { tools } = await call('tools/list');
  event({ type: 'message_start' });
  const use = { type: 'tool_use', id: 't1', name: 'mcp__app__' + tools[0].name, input: { query: message.content } };
  block(0, use, use);
  const result = await call('tools/call', { name: tools[0].name, arguments: use.input });
  say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: result.content, is_error: result.isError }] } });
  // Claude Code runs a tool as soon as its call is written, before the message ends.
  event({ type: 'message_stop' });
  event({ type: 'message_start' });
  event({ type: 'content_block_start', index: 0, content_block: { type: 'text' } });
  event({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: session } });
  say({ type: 'assistant', message: { content: [{ type: 'text', text: session + ' ' + result.content[0].text }] } });
  event({ type: 'message_stop' });
  say({ type: 'result', is_error: false });
});
`);
chmodSync(join(bin, 'claude'), 0o755);

// Stands in for Antigravity CLI: lists models, or reads .agents/mcp_config.json and streams a tool call + reply.
writeFileSync(join(bin, 'agy'), `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
if (process.argv[2] === 'models') {
  console.log('gemini-4-neon-high\tGemini Neon (High)');
  console.log('gemini-4-neon-low\tGemini Neon (Low)');
  console.log('gemini-4-neon-xhigh\tGemini Neon (XHigh)');
  console.log('gemini-pro-orchestrator-neon\tOrchestrator (Neon)');
  process.exit(0);
}
const say = record => console.log(JSON.stringify(record));
const convIndex = process.argv.indexOf('--conversation');
const convId = convIndex >= 0 ? process.argv[convIndex + 1] : 'agy-conv-1';
const config = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.agents/mcp_config.json'), 'utf8'));
const app = config.mcpServers.app;
async function call(method, params) {
  const response = await fetch(app.serverUrl, { method: 'POST', headers: app.headers, body: JSON.stringify({ id: 1, method, params }) });
  return (await response.json()).result;
}
process.on('SIGINT', () => {
  say({ event: 'result', result: { conversation_id: convId, status: 'INTERRUPTED' } });
  process.exit(0);
});
let initialized = false;
require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
  const { message } = JSON.parse(line);
  if (!initialized) {
    initialized = true;
    say({ event: 'init', conversation_id: convId, init: { cwd: process.cwd(), model: 'Gemini Neon' } });
  }
  if (message.content === 'wait') return;
  const { tools } = await call('tools/list');
  const args = { query: message.content };
  say({ event: 'step_update', step_update: { conversation_id: convId, step_index: 1, state: 'ACTIVE', step_type: 'tool', tool_name: 'mcp_app_' + tools[0].name } });
  const result = await call('tools/call', { name: tools[0].name, arguments: args });
  const toolInfo = result.isError
    ? { name: 'mcp_app_' + tools[0].name, parameters: args, error: { message: result.content[0].text } }
    : { name: 'mcp_app_' + tools[0].name, parameters: args, output: result.content[0].text };
  say({ event: 'step_update', step_update: { conversation_id: convId, step_index: 1, state: 'DONE', step_type: 'tool', tool_name: 'mcp_app_' + tools[0].name, tool_info: toolInfo } });
  const tag = convIndex >= 0 ? 'resumed:' + convId : 'new';
  say({ event: 'step_update', step_update: { conversation_id: convId, step_index: 2, state: 'ACTIVE', step_type: 'agent_response', text_delta: tag + ' ' } });
  say({ event: 'step_update', step_update: { conversation_id: convId, step_index: 2, state: 'DONE', step_type: 'agent_response', text_delta: result.content[0].text } });
  say({ event: 'result', result: { conversation_id: convId, status: 'SUCCESS', response: tag + ' ' + result.content[0].text } });
});
`);
chmodSync(join(bin, 'agy'), 0o755);

// Stands in for Codex app-server: answers initialize, model/list, thread/start, thread/resume, and turn/start.
writeFileSync(join(bin, 'codex'), `#!/usr/bin/env node
const say = record => console.log(JSON.stringify(record));
const argOf = prefix => {
  const index = process.argv.findIndex(arg => arg.startsWith(prefix));
  return index >= 0 ? JSON.parse(process.argv[index].slice(prefix.length)) : undefined;
};
const toolsUrl = argOf('mcp_servers.app.url=');
const auth = argOf('mcp_servers.app.http_headers.Authorization=');
async function call(method, params) {
  const response = await fetch(toolsUrl, { method: 'POST', headers: { Authorization: auth }, body: JSON.stringify({ id: 1, method, params }) });
  return (await response.json()).result;
}
let threadId = 'codex-thread-1';
let resumed = false;
require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') return say({ jsonrpc: '2.0', id: msg.id, result: { userAgent: 'fake-codex' } });
  if (msg.method === 'model/list') {
    return say({ jsonrpc: '2.0', id: msg.id, result: { data: [
      { id: 'gpt-6.3-astra', model: 'gpt-6.3-astra', displayName: 'GPT-6.3-Astra', hidden: false,
        supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }] },
      { id: 'internal', model: 'internal', displayName: 'Hidden', hidden: true, supportedReasoningEfforts: [] },
    ] } });
  }
  if (msg.method === 'thread/start') {
    resumed = false;
    return say({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: threadId }, model: msg.params.model ?? 'gpt-6.3-astra', reasoningEffort: 'medium' } });
  }
  if (msg.method === 'thread/resume') {
    resumed = true;
    threadId = msg.params.threadId;
    return say({ jsonrpc: '2.0', id: msg.id, result: { thread: { id: threadId }, model: msg.params.model ?? 'gpt-6.3-astra', reasoningEffort: 'medium' } });
  }
  if (msg.method === 'turn/start') {
    const query = msg.params.input.find(each => each.type === 'text')?.text ?? '';
    say({ jsonrpc: '2.0', method: 'turn/started', params: { threadId, turn: { id: 'turn-1', status: 'inProgress', items: [] } } });
    const { tools } = await call('tools/list');
    const args = { query };
    say({ jsonrpc: '2.0', method: 'item/started', params: { threadId, turnId: 'turn-1', item: { id: 'call-1', type: 'mcpToolCall', server: 'app', tool: tools[0].name, status: 'inProgress', arguments: args } } });
    const result = await call('tools/call', { name: tools[0].name, arguments: args });
    say({ jsonrpc: '2.0', method: 'item/completed', params: { threadId, turnId: 'turn-1', item: {
      id: 'call-1', type: 'mcpToolCall', server: 'app', tool: tools[0].name, status: result.isError ? 'failed' : 'completed', arguments: args,
      result: result.isError ? null : { content: result.content },
      error: result.isError ? { message: result.content[0].text } : null,
    } } });
    const reply = (resumed ? 'resumed:' + threadId : 'new') + ' ' + result.content[0].text;
    say({ jsonrpc: '2.0', method: 'item/started', params: { threadId, turnId: 'turn-1', item: { id: 'msg-1', type: 'agentMessage', text: '' } } });
    say({ jsonrpc: '2.0', method: 'item/agentMessage/delta', params: { threadId, turnId: 'turn-1', itemId: 'msg-1', delta: reply } });
    say({ jsonrpc: '2.0', method: 'item/completed', params: { threadId, turnId: 'turn-1', item: { id: 'msg-1', type: 'agentMessage', text: reply } } });
    say({ jsonrpc: '2.0', method: 'turn/completed', params: { threadId, turn: { id: 'turn-1', status: 'completed', items: [] } } });
  }
});
`);
chmodSync(join(bin, 'codex'), 0o755);
process.env.PATH = bin + delimiter + process.env.PATH;
process.env.AGENT_HOST_CACHE = join(bin, 'models-cache.json');

const search = { name: 'search', description: 'Search', inputSchema: { type: 'object' }, run({ query }, { notify }) {
  notify({ searched: query });
  if (query === 'fail') throw new Error('No such pack');
  return `found ${query}`;
} };

async function open(folder = mkdtempSync(join(tmpdir(), 'agent-host-'))) {
  const agent = agentHost({ folder, instructions: 'Help.', tools: [search] });
  const server = createServer((req, res) => agent.handle('/api/agent/', req, res));
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}/api/agent/`;
  const watching = new AbortController();
  const close = () => { agent.stop(); watching.abort(); server.close(); server.closeAllConnections(); };
  after(close);
  let state = emptyAgent;
  const notices = [];
  let changed = () => {};
  const events = await fetch(`${base}events`, { signal: watching.signal });
  void (async () => {
    let text = '';
    for await (const chunk of events.body.pipeThrough(new TextDecoderStream())) {
      text += chunk;
      const parts = text.split('\n\n');
      text = parts.pop();
      for (const part of parts) {
        const record = JSON.parse(part.slice(6));
        if (record.type === 'app') notices.push(record.event);
        else state = applyRecord(state, record);
      }
      changed();
    }
  })().catch(() => {});
  const until = async check => {
    while (!check(state)) await new Promise(done => { changed = done; });
    return state;
  };
  const post = async (action, body = {}) => {
    const response = await fetch(base + action, { method: 'POST', body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  return { folder, base, notices, post, until, close };
}

const replied = count => state => !state.busy && state.messages.filter(message => message.role === 'assistant').length === count;
const lastText = state => state.messages.at(-1).content[0].text;

test('a reply uses the app\'s tools and names them as the app does', async () => {
  const { post, until } = await open();
  await post('prompt', { message: 'stone wall' });
  const state = await until(replied(2));
  assert.deepEqual(state.messages.map(message => message.role), ['user', 'assistant', 'toolResult', 'assistant']);
  assert.deepEqual(state.messages[1].content, [{ type: 'toolCall', id: 't1', name: 'search', arguments: { query: 'stone wall' } }]);
  assert.equal(lastText(state), '--session-id found stone wall');
  assert.equal(state.chats[0].title, 'stone wall');
  assert.equal(state.model.name, 'fake');
});

test('a tool that throws tells the agent why', async () => {
  const { post, until } = await open();
  await post('prompt', { message: 'fail' });
  const { messages } = await until(replied(2));
  assert.equal(typeof messages[2].timestamp, 'number');
  assert.deepEqual({ ...messages[2], timestamp: undefined }, { timestamp: undefined, role: 'toolResult', toolCallId: 't1', content: [{ type: 'text', text: 'No such pack' }], isError: true });
});

test('a chat survives a restart and resumes the agent\'s session', async () => {
  const first = await open();
  await first.post('prompt', { message: 'one' });
  await first.until(replied(2));
  assert.deepEqual(first.notices, [{ searched: 'one' }]);
  first.close();
  const second = await open(first.folder);
  await second.until(replied(2));
  assert.deepEqual(second.notices, [], 'what a tool told the pages is not repeated');
  await second.post('prompt', { message: 'two' });
  assert.equal(lastText(await second.until(replied(4))), '--resume found two');
});

test('stopping a reply is not an error', async () => {
  const { post, until } = await open();
  await post('prompt', { message: 'wait' });
  await until(state => state.busy && state.messages.length === 1);
  await post('abort');
  assert.equal((await until(state => !state.busy)).error, undefined);
});

test('a new chat stops the running one, and either can be opened again', async () => {
  const { post, until } = await open();
  await post('prompt', { message: 'wait' });
  const { current } = await until(state => state.busy && state.messages.length === 1);
  await post('new');
  await until(state => !state.busy && state.current === undefined && !state.messages.length);
  await post('open', { id: current });
  assert.equal((await until(state => state.messages.length === 1)).busy, false);
  assert.equal((await post('open', { id: 'gone' })).status, 400);
});

test('an agent that dies says why, and the next message starts it again', async () => {
  const { post, until } = await open();
  await post('prompt', { message: 'crash' });
  assert.equal((await until(state => state.error)).error, 'out of memory');
  await post('prompt', { message: 'again' });
  assert.equal((await until(replied(2))).error, undefined);
});

test('another agent starts a new chat; another model keeps it', async () => {
  const { post, until } = await open();
  await post('prompt', { message: 'one' });
  const { current } = await until(replied(2));
  await post('settings', { agent: 'claude', model: 'opus' });
  assert.equal((await until(state => state.settings.model === 'opus')).current, current);
  await post('settings', { agent: 'pi' });
  assert.equal((await until(state => state.settings.agent === 'pi')).current, undefined);
  assert.equal((await post('settings', { agent: 'toString' })).status, 400);
});

test('only the running agent can call the tools', async () => {
  const { base, post, until } = await open();
  assert.equal((await fetch(`${base}tools`, { method: 'POST', body: '{}' })).status, 401);
  await post('prompt', { message: 'one' });
  await until(replied(2));
  assert.equal((await fetch(`${base}tools`, { method: 'POST', body: '{}', headers: { Authorization: 'Bearer wrong' } })).status, 401);
  await post('new');
  assert.equal((await fetch(`${base}tools`, { method: 'POST', body: '{}', headers: { Authorization: 'Bearer undefined' } })).status, 401);
});

test('a Windows .cmd runs its script with Node directly', () => {
  const folder = mkdtempSync(join(tmpdir(), 'agent-host-cmd-'));
  // pnpm's shim, then npm's.
  writeFileSync(join(folder, 'pi.cmd'), '@node  "%~dp0\\cli.js" %*');
  writeFileSync(join(folder, 'other.cmd'), '"%_prog%"  "%dp0%\\other.js" %*');
  assert.deepEqual(windowsCommand('pi', folder), [process.execPath, join(folder, 'cli.js')]);
  assert.deepEqual(windowsCommand('pi', `"${folder}"`), [process.execPath, join(folder, 'cli.js')]);
  assert.deepEqual(windowsCommand('other', folder), [process.execPath, join(folder, 'other.js')]);
  assert.deepEqual(windowsCommand('missing', folder), ['missing']);
  assert.deepEqual(windowsCommand('pi', null), ['pi']);
  assert.deepEqual(windowsCommand('/usr/bin/pi', folder), ['/usr/bin/pi']);
});

test("the page doesn't hear Pi's system prompt", () => {
  const { record } = engines.pi.protocol();
  assert.deepEqual(record({ type: 'message_start', message: { role: 'system', content: '' } }).emit, []);
  assert.equal(record({ type: 'message_start', message: { role: 'user', content: 'hi' } }).emit.length, 1);
});

// The records Claude Code 2.1 wrote for an AskUserQuestion under --permission-prompt-tool stdio.
const ask = { type: 'tool_use', id: 't1', name: 'AskUserQuestion', input: { questions: [
  { question: 'Build dark mode now, or plan it first?', multiSelect: false,
    options: [{ label: 'Build now', description: 'Start right away.' }, { label: 'Plan first (Recommended)', description: 'Confirm first.' }] },
  { question: 'Which colors?', multiSelect: false, options: [{ label: 'All' }] },
  { question: 'What else?', multiSelect: true, options: [{ label: 'Tests (Recommended)' }, { label: 'Docs' }] },
] } };

test('a question from Claude Code ends the turn as an ask_user card, without failing', () => {
  const claude = claudeProtocol();
  claude.command({ type: 'prompt', message: 'Add dark mode', images: [] });
  const [call] = claude.record({ type: 'assistant', message: { content: [ask] } }).emit;
  assert.deepEqual(call.assistantMessageEvent.toolCall, { type: 'toolCall', id: 't1', name: 'ask_user', arguments: {
    question: 'Build dark mode now, or plan it first? Which colors?',
    options: [{ label: 'Plan first', description: 'Confirm first.' }, { label: 'Build now', description: 'Start right away.' }],
    extras: [{ label: 'Tests' }, { label: 'Docs' }],
  } });
  const [answer] = claude.record({ type: 'control_request', request_id: 'r1', request: { tool_name: 'AskUserQuestion', input: ask.input } }).write;
  assert.equal(answer.response.request_id, 'r1');
  assert.equal(answer.response.response.behavior, 'deny');
  assert.equal(answer.response.response.interrupt, true);
  const refused = claude.record({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: 'Rejected' }] } }).emit;
  assert.equal(refused[1].message.isError, false);
  const interrupted = { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } };
  assert.deepEqual(claude.record(interrupted).emit, []);
  assert.deepEqual(claude.record({ type: 'result', is_error: true }).emit, [{ type: 'agent_settled' }]);
});

test('another tool Claude Code asks about may run', () => {
  const input = { command: 'ls' };
  const [answer] = claudeProtocol().record({ type: 'control_request', request_id: 'r2', request: { tool_name: 'Bash', input } }).write;
  assert.deepEqual(answer.response.response, { behavior: 'allow', updatedInput: input });
});

test("an app's own chats give Claude Code's tools Pi's names", () => {
  const read = { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'jobs.jsonl' } };
  const [call] = claudeProtocol().record({ type: 'assistant', message: { content: [read] } }).emit;
  assert.deepEqual(call.assistantMessageEvent.toolCall, { type: 'toolCall', id: 't1', name: 'read', arguments: { file_path: 'jobs.jsonl', path: 'jobs.jsonl' } });
});

test('Antigravity uses the app tools, writes workspace instructions, and resumes its conversation', async () => {
  const first = await open();
  await first.post('settings', { agent: 'agy' });
  await first.until(state => state.settings.agent === 'agy');
  await first.post('prompt', { message: 'bell tower' });
  const state = await first.until(replied(2));
  const guide = readFileSync(join(first.folder, 'workspace', 'AGENTS.md'), 'utf8');
  assert.match(guide, /^Help\./);
  assert.match(guide, /## search\nSearch\nArguments: \{"type":"object"\}/);
  assert.deepEqual(state.messages.map(message => message.role), ['user', 'assistant', 'toolResult', 'assistant']);
  assert.deepEqual(state.messages[1].content, [{ type: 'toolCall', id: 'step-1', name: 'search', arguments: { query: 'bell tower' } }]);
  assert.equal(lastText(state), 'new found bell tower');
  assert.equal(state.model.name, 'Gemini Neon');
  first.close();

  const second = await open(first.folder);
  await second.until(replied(2));
  await second.post('prompt', { message: 'again' });
  assert.equal(lastText(await second.until(replied(4))), 'resumed:agy-conv-1 found again');
});

test('Antigravity steps name the app tool they call and keep why they failed', () => {
  const step = (state, tool_info) => ({ event: 'step_update', step_update: { step_index: 3, state, step_type: 'tool', tool_name: tool_info.name, tool_info } });
  const parameters = { ServerName: 'app', ToolName: 'search', Arguments: { query: 'bell' } };
  const protocol = agyProtocol();
  protocol.record(step('ACTIVE', { name: 'call_mcp_tool', parameters }));
  const [call, , result] = protocol.record(step('ERROR', { name: 'call_mcp_tool', parameters, error: { message: 'No bell' } })).emit;
  assert.deepEqual(call.message.content, [{ type: 'toolCall', id: 'step-3', name: 'search', arguments: { query: 'bell' } }]);
  assert.deepEqual(result.message, { role: 'toolResult', toolCallId: 'step-3', content: [{ type: 'text', text: 'No bell' }], isError: true });
});

test('Antigravity lists models grouped by effort and rejects images cleanly', async () => {
  const models = await engines.agy.models();
  assert.deepEqual(models, [
    { id: 'gemini-4-neon', label: 'Gemini Neon', efforts: ['low', 'high', 'xhigh'] },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)', efforts: [] },
  ]);
  const [failed] = agyProtocol().command({ type: 'prompt', message: 'look', images: [{ data: 'abc', mimeType: 'image/png' }] }).emit;
  assert.equal(failed.type, 'response');
  assert.equal(failed.success, false);
});

test('Codex uses the app tools, streams replies, lists visible models, and resumes threads', async () => {
  const models = await engines.codex.models();
  assert.deepEqual(models, [{ id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra', efforts: ['low', 'high'] }]);

  const first = await open();
  await first.post('settings', { agent: 'codex', model: 'gpt-6.3-astra', effort: 'high' });
  await first.until(state => state.settings.agent === 'codex');
  await first.post('prompt', { message: 'crypt' });
  const state = await first.until(replied(2));
  assert.deepEqual(state.messages.map(message => message.role), ['user', 'assistant', 'toolResult', 'assistant']);
  assert.deepEqual(state.messages[1].content, [{ type: 'toolCall', id: 'call-1', name: 'search', arguments: { query: 'crypt' } }]);
  assert.equal(lastText(state), 'new found crypt');
  assert.equal(state.model.name, 'gpt-6.3-astra');
  first.close();

  const second = await open(first.folder);
  await second.until(replied(2));
  await second.post('prompt', { message: 'again' });
  assert.equal(lastText(await second.until(replied(4))), 'resumed:codex-thread-1 found again');
});

test('models are served from the shared disk cache across restarts', async () => {
  const cacheFile = join(mkdtempSync(join(tmpdir(), 'agent-host-cache-')), 'models.json');
  const seeded = Object.keys(engines).map(agent => ({ agent, label: engines[agent].label, models: [{ id: 'cached', label: 'Cached', efforts: [] }] }));
  writeFileSync(cacheFile, JSON.stringify({ updatedAt: Date.now(), engines: seeded }));
  const prev = process.env.AGENT_HOST_CACHE;
  process.env.AGENT_HOST_CACHE = cacheFile;
  try {
    const { base } = await open();
    const list = await (await fetch(`${base}models`)).json();
    assert.deepEqual(list, seeded);
  } finally {
    process.env.AGENT_HOST_CACHE = prev;
  }
});

test('engineList exposes each engine id and label', () => {
  assert.deepEqual(engineList, Object.entries(engines).map(([agent, { label }]) => ({ agent, label })));
});

test('loadModels reads the disk cache, refreshes stale entries in the background, and probes on refresh', async () => {
  const cacheFile = join(mkdtempSync(join(tmpdir(), 'agent-host-load-')), 'models.json');
  const seeded = Object.keys(engines).map(agent => ({ agent, label: engines[agent].label, models: [{ id: 'cached', label: 'Cached', efforts: [] }] }));
  const prev = process.env.AGENT_HOST_CACHE;
  process.env.AGENT_HOST_CACHE = cacheFile;
  try {
    // Fresh cache is returned directly without probing.
    writeFileSync(cacheFile, JSON.stringify({ updatedAt: Date.now(), engines: seeded }));
    assert.deepEqual(await loadModels(), seeded);

    // Explicit refresh probes live engines and writes the updated cache to disk.
    let updated;
    const fresh = await loadModels({ refresh: true, onUpdate: list => { updated = list; } });
    assert.equal(fresh.find(e => e.agent === 'codex').models[0].id, 'gpt-6.3-astra');
    assert.deepEqual(updated, fresh);
    assert.deepEqual(JSON.parse(readFileSync(cacheFile, 'utf8')).engines, fresh);

    // Stale cache returns cached data immediately and notifies onUpdate once the background refresh completes.
    const staleCacheFile = join(mkdtempSync(join(tmpdir(), 'agent-host-stale-')), 'models.json');
    process.env.AGENT_HOST_CACHE = staleCacheFile;
    writeFileSync(staleCacheFile, JSON.stringify({ updatedAt: 0, engines: seeded }));
    const refreshed = new Promise(resolve => {
      void loadModels({ onUpdate: resolve }).then(immediate => {
        assert.deepEqual(immediate, seeded);
      });
    });
    const bg = await refreshed;
    assert.equal(bg.find(e => e.agent === 'codex').models[0].id, 'gpt-6.3-astra');
  } finally {
    process.env.AGENT_HOST_CACHE = prev;
  }
});

test('codexProtocol supports sandbox, developerInstructions, resume fallback, server request rejection, and built-in tools', () => {
  const codex = codexProtocol({
    model: 'gpt-6.3-astra',
    effort: 'high',
    developerInstructions: 'Follow repo conventions.',
    workspace: '/repo',
    sessionId: 'old-thread',
    sandbox: 'danger-full-access',
  });

  // Initialize -> tries thread/resume with configured sandbox.
  assert.equal(codex.command({ type: 'get_state' }).write[0].method, 'initialize');
  const initReply = codex.record({ jsonrpc: '2.0', id: 1, result: { userAgent: 'codex' } });
  assert.equal(initReply.write[1].method, 'thread/resume');
  assert.equal(initReply.write[1].params.sandbox, 'danger-full-access');
  assert.equal(initReply.write[1].params.threadId, 'old-thread');

  // If thread/resume fails, falls back to thread/start with developerInstructions and sandbox.
  const fallback = codex.record({ jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'thread not found' } });
  assert.deepEqual(fallback.emit, []);
  assert.equal(fallback.write[0].method, 'thread/start');
  assert.equal(fallback.write[0].params.sandbox, 'danger-full-access');
  assert.equal(fallback.write[0].params.developerInstructions, 'Follow repo conventions.');
  assert.equal(fallback.write[0].params.baseInstructions, undefined);

  // Fallback thread/start succeeds and establishes the session.
  const started = codex.record({ jsonrpc: '2.0', id: 3, result: { thread: { id: 'new-thread' }, model: 'gpt-6.3-astra', reasoningEffort: 'high' } });
  assert.equal(started.sessionId, 'new-thread');
  assert.equal(started.emit[0].type, 'response');

  // Server requests from Codex are rejected with -32601 so it never hangs.
  const rejected = codex.record({ jsonrpc: '2.0', id: 99, method: 'item/commandExecution/requestApproval', params: {} });
  assert.deepEqual(rejected, {
    write: [{ jsonrpc: '2.0', id: 99, error: { code: -32601, message: 'not offered here' } }],
    emit: [],
  });

  // commandExecution translates to bash toolCall + toolResult with isError from non-zero exitCode.
  const cmdStart = codex.record({ jsonrpc: '2.0', method: 'item/started', params: { item: { id: 'c1', type: 'commandExecution', command: 'npm test' } } });
  assert.equal(cmdStart.emit[1].assistantMessageEvent.toolName, 'bash');
  const cmdEnd = codex.record({ jsonrpc: '2.0', method: 'item/completed', params: { item: { id: 'c1', type: 'commandExecution', command: 'npm test', aggregatedOutput: 'failed', exitCode: 1 } } });
  assert.deepEqual(cmdEnd.emit[0].message.content, [{ type: 'toolCall', id: 'c1', name: 'bash', arguments: { command: 'npm test' } }]);
  assert.deepEqual(cmdEnd.emit[2].message, { role: 'toolResult', toolCallId: 'c1', content: [{ type: 'text', text: 'failed' }], isError: true });

  // fileChange translates to edit toolCall + toolResult.
  const fileStart = codex.record({ jsonrpc: '2.0', method: 'item/started', params: { item: { id: 'f1', type: 'fileChange', changes: [{ path: 'src/a.js' }] } } });
  assert.equal(fileStart.emit[1].assistantMessageEvent.toolName, 'edit');
  const fileEnd = codex.record({ jsonrpc: '2.0', method: 'item/completed', params: { item: { id: 'f1', type: 'fileChange', changes: [{ path: 'src/a.js' }], aggregatedOutput: 'updated', exitCode: 0 } } });
  assert.deepEqual(fileEnd.emit[0].message.content, [{ type: 'toolCall', id: 'f1', name: 'edit', arguments: { path: 'src/a.js' } }]);
  assert.deepEqual(fileEnd.emit[2].message, { role: 'toolResult', toolCallId: 'f1', content: [{ type: 'text', text: 'updated' }], isError: false });
});

test('probeEngineModels returns full model metadata and supports executable overrides', async () => {
  assert.deepEqual(
    parseAgyModels('\r⠋ Fetching available models...\rgemini-4-neon-high  Gemini Neon (High)\ngemini-4-neon-low  Gemini Neon (Low)\n'),
    [{ id: 'gemini-4-neon', label: 'Gemini Neon', efforts: ['low', 'high'] }],
  );
  const folder = mkdtempSync(join(tmpdir(), 'agent-host-probe-'));
  const customAgy = join(folder, 'custom-agy');
  writeFileSync(customAgy, `#!${process.execPath}\nconsole.log('gemini-4-neon-medium  Gemini Neon (Medium)');\n`, { mode: 0o700 });
  assert.deepEqual(await probeEngineModels('agy', { executable: customAgy }), [
    { id: 'gemini-4-neon', label: 'Gemini Neon', efforts: ['medium'], vision: true },
  ]);
  await assert.rejects(probeEngineModels('agy', { executable: join(folder, 'missing') }), /isn't installed/);
  await assert.rejects(probeEngineModels('unknown'), /Unknown agent/);
});
