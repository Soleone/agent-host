import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { agyProtocol } from './agy.js';
import { claudeProtocol } from './claude.js';
import { codexProtocol } from './codex.js';
import { launch } from './launch.js';

const appServer = JSON.stringify({ mcpServers: { app: {
  type: 'http', url: '${AGENT_HOST_TOOLS}', headers: { Authorization: 'Bearer ${AGENT_HOST_TOKEN}' },
} } });

/** Antigravity leaves the arguments of MCP tools out and expects the agent to read them from files, which is denied. */
const toolGuide = tools => `# Tools

Call these with call_mcp_tool on the server "app". This is all there is to know about their arguments; you can't read files.

${tools.map(({ name, description, inputSchema }) => `## ${name}\n${description}\nArguments: ${JSON.stringify(inputSchema)}`).join('\n\n')}`;

/**
 * The agents a chat can run with. `args` starts one with its built-in tools, the user's own settings, extensions and
 * instruction files off, so it can only use the app's tools. `protocol` speaks Pi's RPC records for it: what to write
 * for a command, and what to write back and what the page hears for one of its records.
 */
export const engines = {
  claude: {
    label: 'Claude',
    args: ({ id, resume, instructions, model, effort }) => ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json',
      '--verbose', '--include-partial-messages', '--replay-user-messages', resume ? '--resume' : '--session-id', id,
      '--restricted', '--tools', '', '--disable-slash-commands', '--strict-mcp-config', '--mcp-config', appServer,
      '--allowedTools', 'mcp__app', '--permission-mode', 'dontAsk', '--system-prompt', instructions,
      ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : [])],
    protocol: claudeProtocol,
    models: claudeModels,
  },
  pi: {
    label: 'Pi',
    args: ({ id, sessions, instructions, model, effort }) => ['--mode', 'rpc', '--session-id', id, '--session-dir', sessions,
      '--no-builtin-tools', '--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-context-files',
      '--extension', fileURLToPath(new URL('pi-extension.js', import.meta.url)), '--system-prompt', instructions,
      ...(model ? ['--model', model] : []), ...(effort ? ['--thinking', effort] : [])],
    protocol: () => ({
      // Pi takes a while to start, so the page hears about the run before Pi says so itself.
      command: record => ({ write: [record], emit: record.type === 'prompt' ? [{ type: 'agent_start' }] : [] }),
      record: record => ({ write: [], emit: pageReads(record) ? [record] : [] }),
    }),
    models: piModels,
  },
  agy: {
    label: 'Antigravity',
    prepare({ workspace, instructions, tools, toolsUrl, token }) {
      mkdirSync(join(workspace, '.agents'), { recursive: true });
      writeFileSync(join(workspace, 'AGENTS.md'), `${instructions}\n\n${toolGuide(tools)}`);
      writeFileSync(join(workspace, '.agents', 'mcp_config.json'), JSON.stringify({
        mcpServers: { app: { serverUrl: toolsUrl, headers: { Authorization: `Bearer ${token}` } } },
      }));
    },
    args: ({ sessionId, resume, workspace, model, effort }) => [
      '--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands',
      '--settings', JSON.stringify({
        trustedWorkspaces: [workspace],
        permissions: {
          allow: ['mcp(app/*)'],
          deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)'],
        },
      }),
      ...(resume && sessionId ? ['--conversation', sessionId] : []),
      ...(model ? ['--model', model] : []),
      ...(effort ? ['--effort', effort] : []),
    ],
    protocol: agyProtocol,
    models: agyModels,
  },
  codex: {
    label: 'Codex',
    args: ({ toolsUrl, token }) => [
      'app-server', '--stdio',
      '-c', `mcp_servers.app.url=${JSON.stringify(toolsUrl)}`,
      '-c', `mcp_servers.app.http_headers.Authorization=${JSON.stringify(`Bearer ${token}`)}`,
    ],
    protocol: codexProtocol,
    models: codexModels,
  },
};

const pageRecords = new Set(['agent_start', 'agent_settled', 'message_start', 'message_update', 'message_end', 'response',
  'extension_ui_request']);

/** Pi also reports turns, tool runs and its system prompt, which the page has no use for. */
function pageReads({ type, message }) {
  return pageRecords.has(type) && (!message || ['user', 'assistant', 'toolResult'].includes(message.role));
}

/** Claude Code's current models, as it tells a host that starts it. Full ids like claude-opus-4-8 are older ones. */
async function claudeModels() {
  return (await probeClaude())
    .filter(({ id }) => !id.startsWith('claude-'))
    .map(({ id, label, efforts }) => ({ id, label, efforts }));
}

async function probeClaude(executable = 'claude') {
  const { response } = await ask(executable, ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
    { type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }, record => record.type === 'control_response');
  if (response.subtype !== 'success') throw new Error(response.error);
  return response.response.models
    .filter(({ value }) => value !== 'default')
    .map(({ value, resolvedModel = value, displayName, supportedEffortLevels }) => ({
      id: value, resolvedId: resolvedModel, label: displayName, efforts: supportedEffortLevels ?? [], vision: true,
    }));
}

const piLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** The models scoped in Pi (`enabledModels` in its settings), or all it can use when none are. */
async function piModels() {
  const all = await probePi();
  const scoped = all.filter(model => model.scoped);
  return (scoped.length ? scoped : all).map(({ id, label, efforts, contextWindow, scoped: isScoped }) => ({
    id, label, efforts,
    ...(typeof contextWindow === 'number' ? { contextWindow } : {}),
    ...(isScoped ? { scoped: true } : {}),
  }));
}

async function probePi(executable = 'pi') {
  const { data } = await ask(executable, ['--mode', 'rpc', '--no-session', '--offline', '--no-extensions'], { type: 'get_available_models' },
    record => record.type === 'response' && record.command === 'get_available_models');
  const settings = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent'), 'settings.json');
  const patterns = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')).enabledModels ?? [] : [];
  const scoped = new Set(patterns.flatMap(pattern => matching(data.models, pattern)));
  return data.models.map(model => {
    const { provider, id, name, reasoning, thinkingLevelMap = {}, contextWindow, input = [] } = model;
    return {
      id: `${provider}/${id}`,
      label: name,
      provider,
      // Pi's own rule: null rules a level out, and xhigh and max must be named.
      efforts: reasoning ? piLevels.filter(level => level === 'xhigh' || level === 'max' ? thinkingLevelMap[level] : thinkingLevelMap[level] !== null) : [],
      vision: input.includes('image'),
      ...(typeof contextWindow === 'number' ? { contextWindow } : {}),
      ...(scoped.has(model) ? { scoped: true } : {}),
    };
  });
}

/** A pattern names provider/id, or else just the id; * matches anything. */
function matching(models, pattern) {
  const glob = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*')}$`, 'i');
  const full = models.filter(({ provider, id }) => glob.test(`${provider}/${id}`));
  return full.length ? full : models.filter(({ id }) => glob.test(id));
}

/** Starts an agent, sends it one request, and resolves with the record that answers it. */
function ask(command, args, request, answers) {
  return new Promise((resolve, reject) => {
    const child = launch(command, args, { cwd: homedir(), timeout: 20_000 });
    child.on('error', error => reject(error.code === 'ENOENT' ? new Error(`${command} isn't installed`) : error));
    child.on('exit', code => reject(new Error(`${command} exited with code ${code} before answering`)));
    child.stdin.on('error', () => {});
    child.stdin.end(`${JSON.stringify(request)}\n`);
    createInterface({ input: child.stdout }).on('line', line => {
      if (!line.startsWith('{')) return;
      const record = JSON.parse(line);
      if (!answers(record)) return;
      resolve(record);
      child.kill();
    });
  });
}

const agyEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const effortSuffix = /\s*\((low|medium|high|xhigh|extra|max)\)\s*$/i;
const slugEffortSuffix = /-(low|medium|high|xhigh|max)$/i;
const ansi = /\u001b\[[0-9;]*[a-zA-Z]/g;

/** Parses `agy models` output into grouped base models with their supported efforts. */
export function parseAgyModels(output) {
  const clean = output.replace(ansi, '');
  const lines = clean.split('\n').map(line => line.split('\r').at(-1) ?? '');
  const errorLine = lines.map(line => line.trim()).find(line => line.startsWith('Error:'));
  if (errorLine) throw new Error(errorLine.replace(/^Error:\s*/, ''));
  const byId = new Map();
  for (const raw of lines) {
    const line = raw.replace(/^[\s*•✓-]+/, '').replace(/\s*(?:\(default\)|\[default\])\s*$/i, '').trim();
    if (!line || /^(?:available models:?|fetching available models\.{0,3})$/i.test(line) || /^[-=]+$/.test(line)) continue;
    const cols = line.split(/\t+|\s{2,}/);
    const hasSlug = cols.length >= 2 && /^[a-z0-9][a-z0-9._-]+$/.test(cols[0]);
    const rawId = hasSlug ? cols[0] : line;
    const rawLabel = hasSlug ? cols[1] : line;
    const match = rawLabel.match(effortSuffix);
    const effort = match ? (match[1].toLowerCase() === 'extra' ? 'xhigh' : match[1].toLowerCase()) : undefined;
    const label = match ? rawLabel.slice(0, match.index).trim() : rawLabel;
    const id = effort ? (hasSlug ? rawId.replace(slugEffortSuffix, '') : label) : rawId;
    const entry = byId.get(id) ?? { id, label, efforts: [] };
    if (effort && !entry.efforts.includes(effort)) entry.efforts.push(effort);
    byId.set(id, entry);
  }
  return [...byId.values()].map(entry => ({
    ...entry,
    efforts: agyEfforts.filter(level => entry.efforts.includes(level)),
  }));
}

/** Antigravity's available models from `agy models`, grouped by base model with their supported efforts. */
async function agyModels() {
  return (await probeAgy()).map(({ id, label, efforts }) => ({ id, label, efforts }));
}

async function probeAgy(executable = 'agy') {
  const output = await new Promise((resolve, reject) => {
    const child = launch(executable, ['models'], { cwd: homedir(), timeout: 20_000 });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', data => { stdout += data; });
    child.stderr.on('data', data => { stderr += data; });
    child.on('error', error => reject(error.code === 'ENOENT' ? new Error(`${executable} isn't installed`) : error));
    child.on('exit', code => {
      const combined = (stdout + stderr).replace(ansi, '').trim();
      if (code) {
        const err = combined.split('\n').map(line => line.trim()).find(line => line.startsWith('Error:'));
        return reject(new Error(err ? err.replace(/^Error:\s*/, '') : combined || `${executable} exited with code ${code}`));
      }
      resolve(stdout);
    });
  });
  const models = parseAgyModels(output);
  if (!models.length) throw new Error("Antigravity isn't signed in: run agy login");
  return models.map(model => ({ ...model, vision: true }));
}

/** Codex's visible models and reasoning efforts from `codex app-server --stdio`. */
async function codexModels() {
  return (await probeCodex()).map(({ id, label, efforts }) => ({ id, label, efforts }));
}

async function probeCodex(executable = 'codex') {
  return new Promise((resolve, reject) => {
    const child = launch(executable, ['app-server', '--stdio'], { cwd: homedir(), timeout: 20_000 });
    let stderr = '';
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-1000); });
    child.on('error', error => reject(error.code === 'ENOENT' ? new Error(`${executable} isn't installed`) : error));
    child.on('exit', code => reject(new Error(stderr.trim() || `${executable} exited with code ${code} before answering`)));
    child.stdin.on('error', () => {});
    createInterface({ input: child.stdout }).on('line', line => {
      if (!line.startsWith('{')) return;
      const record = JSON.parse(line);
      if (record.id === 1) {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'initialized' })}\n`);
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'model/list', params: {} })}\n`);
        return;
      }
      if (record.id !== 2) return;
      child.kill();
      if (record.error) return reject(new Error(record.error.message ?? 'codex model/list failed'));
      const models = (record.result?.data ?? [])
        .filter(({ hidden }) => !hidden)
        .map(({ id, model, displayName, inputModalities = ['image'], supportedReasoningEfforts = [] }) => ({
          id: model ?? id,
          label: displayName ?? model ?? id,
          efforts: supportedReasoningEfforts.map(({ reasoningEffort }) => reasoningEffort).filter(Boolean),
          vision: inputModalities.includes('image'),
        }));
      resolve(models);
    });
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { clientInfo: { name: 'agent-host', version: '0.3.0' } } })}\n`);
  });
}

const probers = { claude: probeClaude, codex: probeCodex, agy: probeAgy, pi: probePi };

/** Probes one engine's CLI directly and returns full model metadata, without chat filtering or caching. */
export async function probeModels(agent, { executable } = {}) {
  if (!Object.hasOwn(probers, agent ?? '')) throw new Error(`Unknown agent: ${agent}`);
  return probers[agent](executable);
}
