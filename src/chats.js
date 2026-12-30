import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { engines } from './engines.js';
import { launch } from './launch.js';

/** The first line of the first prompt, short enough for one row. */
function titleOf(message) {
  const line = message.trim().split('\n')[0].trim();
  return line.length > 60 ? `${line.slice(0, 59)}…` : line;
}

/**
 * The chats of one app, kept in `folder`. Every open page shows the current chat and reads Pi's RPC records, whichever
 * agent replies. One agent runs at a time: opening another chat stops it. A chat stays with the agent it started with,
 * and both the page's records and the agent's own session survive a restart of the app.
 *
 * `start` says how to run a chat's agent: its `args`, `effort` and spawn `options`. `settings` is what a new chat starts
 * with, instead of the settings picked last.
 */
export function agentChats({ folder, start: startOptions, settings: initial }) {
  const records = join(folder, 'chats');
  const indexPath = join(folder, 'chats.json');
  mkdirSync(records, { recursive: true });
  const saved = existsSync(indexPath) ? JSON.parse(readFileSync(indexPath, 'utf8')) : { chats: [] };
  const { chats } = saved;
  let { current } = saved;
  let settings = initial ?? saved.settings ?? { agent: 'claude' };
  const pages = new Set();
  let session;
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
    // Pi stamps its messages itself.
    if (record.message) record = { ...record, message: { timestamp: Date.now(), ...record.message } };
    if (record.type === 'message_end') log = log.filter(each => each.type !== 'message_update');
    log.push(record);
    // Deltas only matter while a reply streams; its message_end holds the whole of it.
    if (record.type !== 'message_update') appendFileSync(join(records, `${current}.jsonl`), `${JSON.stringify(record)}\n`);
    broadcast(record);
  }

  const chatOf = id => chats.find(chat => chat.id === id);
  const listing = () => ({ type: 'chats', chats, current, settings: chatOf(current)?.settings ?? settings });

  function save() {
    chats.sort((a, b) => b.lastActive - a.lastActive);
    writeFileSync(indexPath, `${JSON.stringify({ chats, current, settings })}\n`);
    broadcast(listing());
  }

  function start() {
    const chat = chatOf(current);
    const { agent } = chat.settings;
    const { args, effort, protocolOptions, options } = startOptions(chat);
    const protocol = engines[agent].protocol(protocolOptions ?? effort);
    const child = launch(agent, args, options);
    session = { child, protocol };
    createInterface({ input: child.stdout }).on('line', line => {
      if (!line.startsWith('{') || session?.child !== child) return;
      const { write, emit: heard, sessionId } = protocol.record(JSON.parse(line));
      if (sessionId && chatOf(current).sessionId !== sessionId) {
        chatOf(current).sessionId = sessionId;
        save();
      }
      for (const each of write) child.stdin.write(`${JSON.stringify(each)}\n`);
      for (const record of heard) {
        // Only now does the agent have a session to resume; one that failed to start has none.
        if (record.type === 'message_start' && !chatOf(current).prompted) {
          chatOf(current).prompted = true;
          save();
        }
        emit(record);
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
    const { write, emit: heard, signal } = session.protocol.command(record);
    for (const each of write) session.child.stdin.write(`${JSON.stringify(each)}\n`);
    for (const each of heard) emit(each);
    if (signal) session.child.kill(signal);
  }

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

  return {
    /** Sends a message, in a new chat when none is open. */
    prompt(message, images = []) {
      if (!chatOf(current)) {
        current = randomUUID();
        chats.push({ id: current, title: titleOf(message) || 'Image', lastActive: 0, prompted: false, settings });
      }
      if (!session) start();
      send({ type: 'prompt', message, images: images.map(({ data, mimeType }) => ({ type: 'image', data, mimeType })) });
      chatOf(current).lastActive = Date.now();
      save();
    },
    abort() {
      if (session) send({ type: 'abort' });
    },
    /** Answers a question from one of Pi's extensions, which Pi waits on; every page closes it. */
    answer(reply) {
      if (!session) return;
      send({ type: 'extension_ui_response', ...reply });
      emit({ type: 'extension_ui_answered', id: reply.id });
    },
    open(id) {
      if (!chatOf(id)) throw new Error('That chat no longer exists');
      if (id !== current) show(id);
    },
    fresh: () => show(undefined),
    /** Applies from the next message. Another agent can't continue the chat, so it starts a new one. */
    configure({ agent, model, effort }) {
      if (!Object.hasOwn(engines, agent)) throw new Error(`Unknown agent ${agent}`);
      settings = { agent, model, effort };
      const chat = chatOf(current);
      if (chat && chat.settings.agent !== agent) return show(undefined);
      stop();
      if (chat) chat.settings = settings;
      save();
    },
    /** Streams records to a page: the list of chats, then the current one so far. */
    listen(res) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      for (const record of [listing(), ...log]) res.write(`data: ${JSON.stringify(record)}\n\n`);
      pages.add(res);
      res.on('close', () => pages.delete(res));
    },
    running: () => session !== undefined,
    /** Sends the open pages a record that isn't part of the chat, so opening it again doesn't repeat it. */
    broadcast,
    stop,
  };
}
