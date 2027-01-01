import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.ts';

test('live bid adapter lets the upstream model own its output budget', async () => {
  const { LiveBidLlm } = await import('../src/bid/analysis/llm.ts');
  const originalFetch = globalThis.fetch;
  const originalEnhance = { ...config.enhance };
  let capturedUrl = '';
  let capturedInit;
  config.enhance.apiKey = 'test-local-key';
  config.enhance.baseUrl = 'http://127.0.0.1:3425/v1';
  config.enhance.model = 'local/reasoning-model';
  globalThis.fetch = async (url, init) => {
    capturedUrl = String(url);
    capturedInit = init;
    return new Response(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 120, completion_tokens: 30 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  try {
    const result = await new LiveBidLlm().complete({
      system: 'test system',
      user: 'test user',
      maxTokens: 4096,
      temperature: 0.1,
    });
    assert.equal(capturedUrl, 'http://127.0.0.1:3425/v1/chat/completions');
    const body = JSON.parse(capturedInit.body);
    assert.equal(Object.hasOwn(body, 'max_tokens'), false, 'reasoning models must not receive a fixed max_tokens cap');
    assert.equal(body.model, 'local/reasoning-model');
    assert.deepEqual(body.messages, [
      { role: 'system', content: 'test system' },
      { role: 'user', content: 'test user' },
    ]);
    assert.equal(result.content, '{"ok":true}');
    assert.equal(result.model, 'local/reasoning-model');
  } finally {
    globalThis.fetch = originalFetch;
    Object.assign(config.enhance, originalEnhance);
  }
});
