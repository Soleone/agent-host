/** Loaded by Pi, in Pi's process: registers the app's tools, which run in the app's server. */
export default async function appTools(pi) {
  async function request(method, params, signal) {
    const response = await fetch(process.env.AGENT_HOST_TOOLS, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.AGENT_HOST_TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal,
    });
    if (!response.ok) throw new Error(`The app refused the tool request (${response.status})`);
    const { result, error } = await response.json();
    if (error) throw new Error(error.message);
    return result;
  }
  const { tools } = await request('tools/list');
  for (const { name, description, inputSchema } of tools) {
    pi.registerTool({
      name,
      label: name,
      description,
      parameters: inputSchema,
      async execute(_id, args, signal) {
        const { content, isError } = await request('tools/call', { name, arguments: args }, signal);
        // Pi marks a tool call as failed when it throws.
        if (isError) throw new Error(content[0].text);
        return { content, details: {} };
      },
    });
  }
}
