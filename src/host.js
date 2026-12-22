import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { engines } from './engines.js';
import { launch } from './launch.js';
import { serveTools } from './tools.js';

/** The first line of the first prompt, short enough for one row. */
function titleOf(message) {
  const line = message.trim().split('\n')[0].trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

/**
 * The chats of one app, kept in `folder`. Every open page shows the current chat and reads Pi's RPC records, whichever
 * agent replies. One agent runs at a time: opening another chat stops it. A chat stays with the agent it started with,
 * and both the page's records and the agent's own session survive a restart of the app.
 */
export function agentHost({ folder, instructions, tools }) {
  const records = join(folder, 'chats');
  const workspace = join(folder, 'workspace');
  const indexPath = join(folder, 'chats.json');
  mkdirSync(records, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  /** `settings` is what a new chat starts with: the last one picked. */
  let { chats, current, settings } = existsSync(indexPath)
    ? JSON.parse(readFileSync(indexPath, 'utf8'))
    : { chats: [], settings: { agent: 'claude' } };
  const pages = new Set();
  let session;
  let models;
  /** Every record of the current chat, minus the deltas of replies that have ended. */
  let log = load(current);

  function load(id) {
    const path = join(records, `${id}.jsonl`);
    if (!id || !existsSync(path)) return [];
    // A reply that a restart cut off doesn't stay busy.
    return [...readFileSync(path, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)), { type: 'exit' }];
  }

  function broadcast(record) {
    for (const page of pages) page.write(`data: ${JSON.stringify(record)}\n\n`);
  }

  function emit(record) {
    if (record.type === 'message_end') log = log.filter(each => each.type !== 'message_update');
    log.push(record);
    // Deltas only matter while a reply streams; its message_end holds the whole of it.
    if (record.type !== 'message_update') appendFileSync(join(records, `${current}.jsonl`), `${JSON.stringify(record)}\n`);
    broadcast(record);
  }

  /** Tells the open pages what a tool did. Not part of the chat, so opening it again doesn't repeat it. */
  const notify = event => broadcast({ type: 'app', event });

  const chatOf = id => chats.find(chat => chat.id === id);
  const listing = () => ({ type: 'chats', chats, current, settings: chatOf(current)?.settings ?? settings });

  function save() {
    chats.sort((a, b) => b.lastActive - a.lastActive);
    writeFileSync(indexPath, `${JSON.stringify({ chats, current, settings })}\n`);
    broadcast(listing());
  }

  function start(toolsUrl) {
    const { id, prompted, settings: { agent, model, effort } } = chatOf(current);
    const token = randomUUID();
    const protocol = engines[agent].protocol(effort);
    const args = engines[agent].args({ id, resume: prompted, sessions: join(folder, 'sessions'), instructions, model, effort });
    const child = launch(agent, args, { cwd: workspace, env: { ...process.env, AGENT_HOST_TOOLS: toolsUrl, AGENT_HOST_TOKEN: token } });
    session = { child, protocol, token };
    createInterface({ input: child.stdout }).on('line', line => {
      if (!line.startsWith('{') || session?.child !== child) return;
      for (const heard of protocol.record(JSON.parse(line))) {
        // Only now does the agent have a session to resume; one that failed to start has none.
        if (heard.type === 'message_start' && !chatOf(current).prompted) {
          chatOf(current).prompted = true;
          save();
        }
        emit(heard);
      }
    });
    // An agent that failed to start or died breaks the pipe; its error and exit handlers say why.
    child.stdin.on('error', () => {});
    let stderr = '';
    child.stderr.on('data', data => { stderr = (stderr + data).slice(-2000); });
    const ended = error => {
      if (session?.child !== child) return;
      session = undefined;
      emit({ type: 'exit', error });
    };
    child.on('error', error => ended(`Can't start ${engines[agent].label}: ${error.message}`));
    child.on('exit', code => ended(code ? stderr.trim() || `${engines[agent].label} exited with code ${code}` : undefined));
    send({ type: 'get_state' });
  }

  function send(record) {
    const { write, emit: heard } = session.protocol.command(record);
    for (const each of write) session.child.stdin.write(`${JSON.stringify(each)}\n`);
    for (const each of heard) emit(each);
  }

  /** Ends the agent, and with it its token, so nothing it still had going can reach the app. */
  function stop() {
    if (!session) return;
    const { child } = session;
    session = undefined;
    emit({ type: 'exit' });
    child.kill();
  }

  /** Shows chat `id`, or a new one for undefined, on every page. */
  function show(id) {
    stop();
    current = id;
    log = load(id);
    broadcast({ type: 'reset' });
    for (const record of log) broadcast(record);
    save();
  }

  const actions = {
    'POST prompt'({ message, images = [] }, toolsUrl) {
      if (!chatOf(current)) {
        current = randomUUID();
        chats.push({ id: current, title: titleOf(message) || 'Image', lastActive: 0, prompted: false, settings });
      }
      if (!session) start(toolsUrl);
      send({ type: 'prompt', message, images: images.map(({ data, mimeType }) => ({ type: 'image', data, mimeType })) });
      chatOf(current).lastActive = Date.now();
      save();
    },
    'POST abort'() {
      if (session) send({ type: 'abort' });
    },
    'POST open'({ id }) {
      if (!chatOf(id)) throw new Error('That chat no longer exists');
      if (id !== current) show(id);
    },
    'POST new': () => show(undefined),
    /** Applies from the next message. Another agent can't continue the chat, so it starts a new one. */
    'POST settings'({ agent, model, effort }) {
      if (!Object.hasOwn(engines, agent)) throw new Error(`Unknown agent ${agent}`);
      settings = { agent, model, effort };
      const chat = chatOf(current);
      if (chat && chat.settings.agent !== agent) return show(undefined);
      stop();
      if (chat) chat.settings = settings;
      save();
    },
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

  /** Streams records to a page: the list of chats, then the current one so far. */
  function listen(res) {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    for (const record of [listing(), ...log]) res.write(`data: ${JSON.stringify(record)}\n\n`);
    pages.add(res);
    res.on('close', () => pages.delete(res));
  }

  return {
    /**
     * Answers a request under the path the app gives the agent, `base`. The app does its own checks first, such as the
     * Host header; only the agent's tool requests are authorized here.
     */
    async handle(base, req, res) {
      const action = req.url.slice(base.length).split('?')[0];
      if (action === 'tools') {
        if (!session || req.headers.authorization !== `Bearer ${session.token}`) return res.writeHead(401).end();
        return serveTools(tools, notify, req, res);
      }
      if (`${req.method} ${action}` === 'GET events') return listen(res);
      const run = actions[`${req.method} ${action}`];
      let status = run ? 200 : 404;
      let body = { error: 'Not found' };
      if (run) {
        try {
          const input = req.method === 'POST' ? await readJson(req) : undefined;
          body = await run(input, `http://127.0.0.1:${req.socket.localPort}${base}tools`) ?? {};
        } catch (error) {
          status = 400;
          body = { error: error.message };
        }
      }
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    },
    stop,
  };
}
