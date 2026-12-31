import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { toolContent } from '../src/host.js';
import { serveTools } from '../src/tools.js';

async function call(run) {
  const req = Readable.from([Buffer.from(JSON.stringify({ id: 1, method: 'tools/call', params: { name: 'view' } }))]);
  req.method = 'POST';
  const res = new EventEmitter();
  res.writeHead = () => {};
  res.end = data => { res.result = JSON.parse(data).result; };
  await serveTools([{ name: 'view', run }], () => {}, req, res);
  return res.result;
}

test('only explicit tool content sends native image blocks', async () => {
  const content = [{ type: 'text', text: 'screen' }, { type: 'image', data: 'YQ==', mimeType: 'image/png' }];
  assert.deepEqual(await call(() => toolContent(content)), { content });
  assert.deepEqual(await call(() => ({ content })), { content: [{ type: 'text', text: JSON.stringify({ content }) }] });
  assert.deepEqual(await call(() => { throw Error('failed'); }), { content: [{ type: 'text', text: 'failed' }], isError: true });
});
