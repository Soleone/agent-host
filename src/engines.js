import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { claudeProtocol } from './claude.js';
import { launch } from './launch.js';

const appServer = JSON.stringify({ mcpServers: { app: {
  type: 'http', url: '${AGENT_HOST_TOOLS}', headers: { Authorization: 'Bearer ${AGENT_HOST_TOKEN}' },
} } });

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
};

const pageRecords = new Set(['agent_start', 'agent_settled', 'message_start', 'message_update', 'message_end', 'response',
  'extension_ui_request']);

/** Pi also reports turns, tool runs and its system prompt, which the page has no use for. */
function pageReads({ type, message }) {
  return pageRecords.has(type) && (!message || ['user', 'assistant', 'toolResult'].includes(message.role));
}

/** Claude Code's current models, as it tells a host that starts it. Full ids like claude-opus-4-8 are older ones. */
async function claudeModels() {
  const { response } = await ask('claude', ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'],
    { type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } }, record => record.type === 'control_response');
  if (response.subtype !== 'success') throw new Error(response.error);
  return response.response.models
    .filter(({ value }) => value !== 'default' && !value.startsWith('claude-'))
    .map(({ value, displayName, supportedEffortLevels }) => ({ id: value, label: displayName, efforts: supportedEffortLevels ?? [] }));
}

const piLevels = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** The models scoped in Pi (`enabledModels` in its settings), or all it can use when none are. */
async function piModels() {
  const { data } = await ask('pi', ['--mode', 'rpc', '--no-session', '--offline', '--no-extensions'], { type: 'get_available_models' },
    record => record.type === 'response' && record.command === 'get_available_models');
  const settings = join(process.env.PI_CODING_AGENT_DIR ?? join(homedir(), '.pi', 'agent'), 'settings.json');
  const patterns = existsSync(settings) ? JSON.parse(readFileSync(settings, 'utf8')).enabledModels ?? [] : [];
  const scoped = new Set(patterns.flatMap(pattern => matching(data.models, pattern)));
  return (scoped.size ? [...scoped] : data.models).map(({ provider, id, name, reasoning, thinkingLevelMap = {} }) => ({
    id: `${provider}/${id}`,
    label: name,
    // Pi's own rule: null rules a level out, and xhigh and max must be named.
    efforts: reasoning ? piLevels.filter(level => level === 'xhigh' || level === 'max' ? thinkingLevelMap[level] : thinkingLevelMap[level] !== null) : [],
  }));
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
    const child = launch(command, args, { cwd: homedir() });
    child.on('error', reject);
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
