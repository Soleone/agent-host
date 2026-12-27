import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { agentChats } from './chats.js';
import { engines } from './engines.js';
import { serveTools } from './tools.js';

export { agentChats };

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
  let models;
  const chats = agentChats({
    folder,
    start({ id, sessionId, prompted, settings: { agent, model, effort } }) {
      token = randomUUID();
      engines[agent].prepare?.({ workspace, instructions, toolsUrl, token });
      return {
        args: engines[agent].args({ id, sessionId, resume: prompted, sessions: join(folder, 'sessions'), workspace, instructions, model, effort }),
        effort,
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
    /** Each agent with its models, or why it can't be used. Asked once, since both CLIs take seconds to answer. */
    'GET models'() {
      models ??= Promise.all(Object.entries(engines).map(async ([agent, { label, models: list }]) => {
        try {
          return { agent, label, models: await list() };
        } catch (error) {
          return { agent, label, models: [], error: error.message };
        }
      }));
      return models;
    },
  };

  return {
    /**
     * Answers a request under the path the app gives the agent, `base`. The app does its own checks first, such as the
     * Host header; only the agent's tool requests are authorized here.
     */
    async handle(base, req, res) {
      const action = req.url.slice(base.length).split('?')[0];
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
          body = await run(input) ?? {};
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
