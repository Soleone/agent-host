import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { agentChats } from './chats.js';
import { engines } from './engines.js';
import { serveTools } from './tools.js';

export { agentChats };
export { parseAgyModels, probeModels as probeEngineModels } from './engines.js';
export { launch, windowsCommand } from './launch.js';
export { toolContent } from './tools.js';

export const engineList = Object.entries(engines).map(([agent, { label }]) => ({ agent, label }));

const CACHE_TTL_MS = 60 * 60 * 1000;
const cachePath = () => process.env.AGENT_HOST_CACHE ?? join(process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache'), 'agent-host', 'models.json');

let cached;
let refreshing;
const modelListeners = new Set();

function readModelCache(file) {
  if (!existsSync(file)) return undefined;
  try {
    const data = JSON.parse(readFileSync(file, 'utf8'));
    const keys = Object.keys(engines);
    if (!Array.isArray(data.engines) || data.engines.length !== keys.length) return undefined;
    if (keys.some((agent, i) => data.engines[i]?.agent !== agent)) return undefined;
    return { file, updatedAt: data.updatedAt, engines: data.engines };
  } catch {
    return undefined;
  }
}

function writeModelCache(file, list) {
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ updatedAt: Date.now(), engines: list })}\n`);
  } catch {
    // Cache is best-effort; never fail a models request over disk permissions.
  }
}

function probeModels() {
  const file = cachePath();
  refreshing ??= Promise.all(Object.entries(engines).map(async ([agent, { label, models: list }]) => {
    try {
      return { agent, label, models: await list() };
    } catch (error) {
      return { agent, label, models: [], error: error.message };
    }
  })).then(list => {
    cached = { file, updatedAt: Date.now(), engines: list };
    writeModelCache(file, list);
    const notify = [...modelListeners];
    modelListeners.clear();
    for (const fn of notify) fn(list);
    return list;
  }).finally(() => { refreshing = undefined; });
  return refreshing;
}

/** Each agent with its models, served from a shared disk cache and refreshed in the background when stale. */
export async function loadModels({ refresh = false, onUpdate } = {}) {
  if (refresh) {
    if (onUpdate) modelListeners.add(onUpdate);
    return probeModels();
  }
  const file = cachePath();
  if (cached?.file !== file) cached = readModelCache(file);
  if (cached) {
    const stale = Date.now() - cached.updatedAt > CACHE_TTL_MS || cached.engines.some(each => each.error);
    if (stale) {
      if (onUpdate) modelListeners.add(onUpdate);
      void probeModels();
    }
    return cached.engines;
  }
  if (onUpdate) modelListeners.add(onUpdate);
  return probeModels();
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/** Chats with an agent that can only use the app's `tools`, answered over HTTP. */
export function agentHost({ folder, instructions, tools }) {
  const workspace = join(folder, 'workspace');
  mkdirSync(workspace, { recursive: true });
  let toolsUrl;
  /** Made for each start of the agent and refused once it stops, so nothing it still had going can reach the app. */
  let token;
  const chats = agentChats({
    folder,
    start({ id, sessionId, prompted, settings: { agent, model, effort } }) {
      token = randomUUID();
      engines[agent].prepare?.({ workspace, instructions, tools, toolsUrl, token });
      return {
        args: engines[agent].args({ id, sessionId, resume: prompted, sessions: join(folder, 'sessions'), workspace, instructions, toolsUrl, token, model, effort }),
        effort,
        protocolOptions: agent === 'codex' ? { model, effort, instructions, workspace, sessionId: prompted ? sessionId : undefined } : undefined,
        options: { cwd: workspace, env: { ...process.env, AGENT_HOST_TOOLS: toolsUrl, AGENT_HOST_TOKEN: token } },
      };
    },
  });
  /** Tells the open pages what a tool did. */
  const notify = event => chats.broadcast({ type: 'app', event });

  const actions = {
    'POST prompt': ({ message, images }) => chats.prompt(message, images),
    'POST abort': chats.abort,
    'POST open': ({ id }) => chats.open(id),
    'POST new': chats.fresh,
    'POST settings': chats.configure,
    /** Each agent with its models, served from a shared disk cache and refreshed in the background when stale. */
    'GET models'(_input, query) {
      return loadModels({
        refresh: query.get('refresh') === '1',
        onUpdate: list => chats.broadcast({ type: 'models', engines: list }),
      });
    },
  };

  return {
    /**
     * Answers a request under the path the app gives the agent, `base`. The app does its own checks first, such as the
     * Host header; only the agent's tool requests are authorized here.
     */
    async handle(base, req, res) {
      const [action, search = ''] = req.url.slice(base.length).split('?');
      const query = new URLSearchParams(search);
      if (action === 'tools') {
        if (!chats.running() || req.headers.authorization !== `Bearer ${token}`) return res.writeHead(401).end();
        return serveTools(tools, notify, req, res);
      }
      if (`${req.method} ${action}` === 'GET events') return chats.listen(res);
      const run = actions[`${req.method} ${action}`];
      let status = run ? 200 : 404;
      let body = { error: 'Not found' };
      if (run) {
        try {
          const input = req.method === 'POST' ? await readJson(req) : undefined;
          toolsUrl = `http://127.0.0.1:${req.socket.localPort}${base}tools`;
          body = await run(input, query) ?? {};
        } catch (error) {
          status = 400;
          body = { error: error.message };
        }
      }
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    },
    stop: chats.stop,
  };
}
