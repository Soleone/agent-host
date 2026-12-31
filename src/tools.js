// The app's tools over HTTP, as the MCP requests both engines need: Claude Code connects as an MCP client, and
// pi-extension.js sends the same two requests for Pi.

const blocks = Symbol('tool content');

/** Explicit wrapper so ordinary data, even a { content: ... } object, still returns JSON text. */
export function toolContent(content) {
  return { [blocks]: content };
}

/** Answers one MCP request with the app's tools. `req` must already be authorized. */
export async function serveTools(tools, notify, req, res) {
  // The tools have nothing to push, so there is no stream to open.
  if (req.method !== 'POST') return res.writeHead(405).end();
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const { id, method, params } = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  // Notifications have no id and get no answer.
  if (id === undefined) return res.writeHead(202).end();
  const stop = new AbortController();
  res.once('close', () => stop.abort());
  const answer = await respond(tools, method, params, { signal: stop.signal, notify });
  if (res.destroyed) return;
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ jsonrpc: '2.0', id, ...answer }));
}

async function respond(tools, method, params, options) {
  if (method === 'initialize') {
    return { result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'app', version: '1' } } };
  }
  if (method === 'ping') return { result: {} };
  if (method === 'tools/list') {
    return { result: { tools: tools.map(({ name, description, inputSchema, annotations }) => ({ name, description, inputSchema, annotations })) } };
  }
  if (method === 'tools/call') {
    const tool = tools.find(({ name }) => name === params.name);
    if (!tool) return { error: { code: -32602, message: `Unknown tool ${params.name}` } };
    try {
      const output = await tool.run(params.arguments ?? {}, options);
      return { result: { content: output?.[blocks] ?? [{ type: 'text', text: typeof output === 'string' ? output : JSON.stringify(output) }] } };
    } catch (error) {
      // The agent reads why and can try again.
      return { result: { content: [{ type: 'text', text: error.message }], isError: true } };
    }
  }
  return { error: { code: -32601, message: `Unknown method ${method}` } };
}
