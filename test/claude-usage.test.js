import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claudeProtocol } from '../src/claude.js';

test('Claude reports prompt totals once, including cache reads and writes', () => {
  const protocol = claudeProtocol('low');
  const usage = { input_tokens: 12, output_tokens: 3, cache_creation_input_tokens: 20, cache_read_input_tokens: 40 };
  const result = protocol.record({ type: 'result', usage, total_cost_usd: 0.03 });
  assert.deepEqual(result.emit, [{ type: 'agent_settled', estimatedCostUsd: 0.03,
    usage: { inputTokens: 12, outputTokens: 3, cacheWriteTokens: 20, cacheReadTokens: 40, totalTokens: 75 } }]);
});

test('unavailable Claude usage stays absent and malformed fields do not leak', () => {
  const protocol = claudeProtocol();
  for (const usage of [undefined, {}, { input_tokens: 4, output_tokens: -1 }, { input_tokens: '5', output_tokens: 4 }])
    assert.deepEqual(protocol.record({ type: 'result', usage, total_cost_usd: -2 }).emit, [{ type: 'agent_settled' }]);
});
