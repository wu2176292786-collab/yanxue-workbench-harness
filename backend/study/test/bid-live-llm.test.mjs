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

async function withEnhanceStub(handler, run) {
  const originalFetch = globalThis.fetch;
  const originalEnhance = { ...config.enhance };
  config.enhance.apiKey = 'test-local-key';
  config.enhance.baseUrl = 'http://127.0.0.1:3425/v1';
  config.enhance.model = 'local/reasoning-model';
  let calls = 0;
  globalThis.fetch = async (url, init) => {
    calls++;
    return handler(calls, url, init);
  };
  try {
    await run(() => calls);
  } finally {
    globalThis.fetch = originalFetch;
    Object.assign(config.enhance, originalEnhance);
  }
}

const okChoice = () => new Response(
  JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '{"ok":true}' } }] }),
  { status: 200, headers: { 'content-type': 'application/json' } },
);

test('live bid adapter retries a transient upstream failure with backoff', async () => {
  const { LiveBidLlm } = await import('../src/bid/analysis/llm.ts');
  const sleeps = [];
  await withEnhanceStub(async (call) => {
    if (call === 1) return new Response('upstream unavailable', { status: 502 });
    return okChoice();
  }, async (calls) => {
    const llm = new LiveBidLlm({ retryDelaysMs: [7, 11], sleep: async (ms) => { sleeps.push(ms); } });
    const result = await llm.complete({ system: 'sys', user: 'usr', maxTokens: 4096 });
    assert.equal(result.content, '{"ok":true}');
    assert.equal(calls(), 2);
    assert.deepEqual(sleeps, [7]);
  });
});

test('live bid adapter retries connection failures and stops after the bounded attempts', async () => {
  const { LiveBidLlm } = await import('../src/bid/analysis/llm.ts');
  const { TextLlmError } = await import('../src/plans/llm.ts');
  const sleeps = [];
  await withEnhanceStub(async () => { throw new TypeError('socket hang up'); }, async (calls) => {
    const llm = new LiveBidLlm({ retryDelaysMs: [7, 11], sleep: async (ms) => { sleeps.push(ms); } });
    await assert.rejects(
      () => llm.complete({ system: 'sys', user: 'usr' }),
      (err) => err instanceof TextLlmError && err.kind === 'upstream' && err.retryable === true && /连接失败/.test(err.message),
    );
    assert.equal(calls(), 3);
    assert.deepEqual(sleeps, [7, 11]);
  });
});

test('live bid adapter stops on 502 after two retries and does not retry client errors', async () => {
  const { LiveBidLlm } = await import('../src/bid/analysis/llm.ts');
  const { TextLlmError } = await import('../src/plans/llm.ts');
  const sleeps502 = [];
  await withEnhanceStub(async () => new Response('bad gateway', { status: 502 }), async (calls) => {
    const llm = new LiveBidLlm({ retryDelaysMs: [7, 11], sleep: async (ms) => { sleeps502.push(ms); } });
    await assert.rejects(
      () => llm.complete({ system: 'sys', user: 'usr' }),
      (err) => err instanceof TextLlmError && err.status === 502 && err.retryable === true,
    );
    assert.equal(calls(), 3);
    assert.deepEqual(sleeps502, [7, 11]);
  });
  const sleeps400 = [];
  await withEnhanceStub(async () => new Response('bad request', { status: 400 }), async (calls) => {
    const llm = new LiveBidLlm({ retryDelaysMs: [7, 11], sleep: async (ms) => { sleeps400.push(ms); } });
    await assert.rejects(
      () => llm.complete({ system: 'sys', user: 'usr' }),
      (err) => err instanceof TextLlmError && err.status === 400 && err.retryable === false,
    );
    assert.equal(calls(), 1);
    assert.deepEqual(sleeps400, []);
  });
});

test('live bid adapter does not retry a successful HTTP response with an unfinished answer', async () => {
  const { LiveBidLlm } = await import('../src/bid/analysis/llm.ts');
  const { TextLlmError } = await import('../src/plans/llm.ts');
  const sleeps = [];
  await withEnhanceStub(async () => new Response(
    JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '' } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  ), async (calls) => {
    const llm = new LiveBidLlm({ retryDelaysMs: [7, 11], sleep: async (ms) => { sleeps.push(ms); } });
    await assert.rejects(
      () => llm.complete({ system: 'sys', user: 'usr' }),
      (err) => err instanceof TextLlmError && err.retryable === false && /没写完/.test(err.message),
    );
    assert.equal(calls(), 1);
    assert.deepEqual(sleeps, []);
  });
});
