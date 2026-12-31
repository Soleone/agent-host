# @soleone/agent-host

Run Claude Code, Pi, Antigravity (`agy`), or Codex (`codex`) inside a local app's Node server, limited to the tools the app gives it.

The agent starts with its built-in tools off (or denied), so it has no shell and can't read or write files. It only sees the app's own tools, which run in the app's server, so the app decides what each one may do. Each agent uses the sign-in its CLI already has.

## Server

```js
import { agentHost } from '@soleone/agent-host';

const agent = agentHost({
  folder: '/path/for/chats',
  instructions: 'You help the user find assets.', // the whole system prompt
  tools: [{
    name: 'search_assets',
    description: 'Search the library.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    run: async ({ query }, { signal, notify }) => search(query, signal), // text, or data sent as JSON
  }],
});

// In the app's request handler, after its own checks (Host header, JSON content type):
if (path.startsWith('/api/agent/')) return agent.handle('/api/agent/', req, res);

// When the app shuts down:
agent.stop();
```

The server must listen on `127.0.0.1`. The agent calls the tools at `/api/agent/tools` with a token made for each start of the agent; everything else under the path is for the page and relies on the app's own checks.

For a screenshot, import `toolContent` from `@soleone/agent-host` and return
`toolContent([{ type: 'text', text: 'Current view' }, { type: 'image', mimeType: 'image/png', data: png.toString('base64') }])`.
This sends native MCP content to the agent. Image support depends on the client and model. Ordinary objects still become JSON text.

Tools that only observe local state can declare `annotations: { readOnlyHint: true, openWorldHint: false }` for MCP clients. Leave these hints off actions that change the target.

## Page

```js
import { agentClient } from '@soleone/agent-host/client';

const agent = agentClient('/api/agent/');
const stop = agent.watch(state => render(state)); // messages, busy, error, chats, settings
await agent.prompt('Find me a stone wall', []);
```

When a tool changes something the page shows, it can call `notify(event)`. Every open page gets the event once, as the second callback of `watch(onState, onEvent)`. Opening the chat again doesn't repeat it.

`messages` are Pi's, whichever agent replies. Drawing them is up to the app, for example with the `@soleone/agent` component.

## With the agent's own tools

An app whose agent needs a shell or files uses `agentChats` instead. It keeps and streams the chats the same way, but the app starts the agents with its own arguments and has its own routes. Nothing limits the agent here beyond those arguments.

```js
import { agentChats } from '@soleone/agent-host';

const chats = agentChats({
  folder: '/path/for/chats',
  start: ({ id, prompted, settings }) => ({ args: argumentsFor(id, prompted, settings), options: { cwd } }),
});

chats.listen(res); // the page reads it with `applyRecord` from the client
chats.prompt('What failed last night?');
```

The page gets both agents' tools by Pi's names, like `bash` and `read`. Claude Code's AskUserQuestion arrives as a call to `ask_user`, and questions from Pi's extensions as `dialogs`, which `chats.answer` answers.

## Good to know

- One agent runs at a time. Opening another chat stops a reply that is still going.
- A chat stays with the agent it started with; picking the other one starts a new chat.
- Chats survive a restart of the app. A reply that was cut off doesn't continue by itself.
- On Windows, the CLIs' `.cmd` files are skipped and their script runs with the app's own Node.

## Releasing

From a clean `main`, logged in to npm:

```sh
pnpm release:dry-run  # preview, changes nothing
pnpm release          # pick the version, the rest runs by itself
```

It runs the tests, updates `CHANGELOG.md`, commits, tags, publishes to npm and pushes.
