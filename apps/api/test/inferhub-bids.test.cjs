const { test } = require('node:test');
const assert = require('node:assert/strict');
const { InferHubProvider } = require('../dist/ai/providers');
const { inferhubBidDefaults } = require('../dist/ai/bids');

const model = {
  id: 'local/test',
  maxOutputTokens: 100,
  outputParameter: 'max_tokens',
  adaptiveBidding: true,
  ...inferhubBidDefaults,
};
const request = { model, messages: [{ role: 'user', content: 'test' }] };
const refusal = (error = { code: 'no_provider_under_bid' }, status = 402, extra = {}) =>
  Response.json({ error, ...extra }, { status, headers: { 'retry-after': '0' } });
const price = ({ headers }) => [headers['x-max-input-price'], headers['x-max-output-price']];
const levels = [
  ['0.010000', '0.040000'],
  ['0.050000', '0.200000'],
  ['0.100000', '0.400000'],
  ['0.200000', '0.800000'],
];
const deadline = () => AbortSignal.timeout(3000);
const attempt = (provider, input = request) => provider.complete(input, deadline());

test('low bids rise only after explicit rejection and stop at the configured maximum', async () => {
  const calls = [];
  const provider = new InferHubProvider('secret', async (_, init) => {
    calls.push(init);
    return refusal();
  });
  await assert.rejects(attempt(provider), { code: 'PROVIDER_BID_LIMIT', unbilled: true, retryable: false });
  assert.deepEqual(calls.map(price), levels);
  assert.ok(calls.every((c) => c.body === calls[0].body && c.signal === calls[0].signal));
  assert.equal(JSON.parse(calls[0].body).model, model.id);
  calls.length = 0;
  await assert.rejects(
    attempt(provider, { ...request, model: { ...model, inputMicrosPerMillion: 1, outputMicrosPerMillion: 2 } }),
    { code: 'PROVIDER_BID_LIMIT' },
  );
  assert.deepEqual(calls.map(price), [
    ['0.000001', '0.000001'],
    ['0.000001', '0.000002'],
  ]);
});

test('streaming bids stop at acceptance, including after partial output or a stream failure', async () => {
  for (const end of ['[DONE]', '{"error":{"error_class":"no_provider_under_bid"}}']) {
    const calls = [];
    const provider = new InferHubProvider('secret', async (_, init) => {
      calls.push(init);
      if (calls.length === 1) return refusal({ error_class: 'no_provider_under_bid' });
      return new Response('data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: ' + end + '\n\n', {
        headers: { 'content-type': 'text/event-stream' },
      });
    });
    let text = '';
    const consume = async () => {
      for await (const event of provider.stream(request, deadline())) text += event.text;
    };
    if (end === '[DONE]') await consume();
    else await assert.rejects(consume(), { code: 'PROVIDER_UNAVAILABLE' });
    assert.equal(text, 'OK');
    assert.deepEqual(calls.map(price), levels.slice(0, 2));
  }
});

test('auth, balance, busy, ambiguous, failed or possibly billed responses never raise the bid', async () => {
  for (const [respond, code] of [
    [() => refusal({ code: 'bad_key' }, 401), 'PROVIDER_AUTH'],
    [() => new Response('unreadable', { status: 402 }), 'INVALID_PROVIDER_RESPONSE'],
    [() => refusal({ code: 'insufficient_balance' }), 'PROVIDER_BALANCE'],
    [() => refusal({ code: 'rate_limit' }, 429), 'PROVIDER_BUSY'],
    [() => refusal({ code: 'no_provider_under_bid' }, 503), 'PROVIDER_UNAVAILABLE'],
    [() => refusal(undefined, 402, { usage: { cost: '0.001' } }), 'INVALID_PROVIDER_RESPONSE'],
    [() => refusal({ code: 'no_provider_under_bid', error_class: 'balance' }), 'INVALID_PROVIDER_RESPONSE'],
    [() => Response.json({ error: { code: 'no_provider_under_bid' } }), 'INVALID_PROVIDER_RESPONSE'],
    [
      () => {
        throw Error('disconnected');
      },
      'PROVIDER_UNAVAILABLE',
    ],
  ]) {
    const calls = [];
    const provider = new InferHubProvider('secret', async (_, init) => {
      calls.push(init);
      return respond();
    });
    await assert.rejects(attempt(provider), { code });
    assert.deepEqual(calls.map(price), levels.slice(0, 1));
  }
});

test('capacity retries reuse the bid and share one retry allowance across all levels', async () => {
  const calls = [];
  const provider = new InferHubProvider('secret', async (_, init) => {
    calls.push(init);
    if (calls.length === 2) return refusal();
    return refusal({ code: 'capacity_saturated' }, 429);
  });
  await assert.rejects(attempt(provider), { code: 'PROVIDER_BUSY' });
  assert.deepEqual(calls.map(price), [levels[0], levels[0], levels[1]]);
});

test('cancellation and withdrawn authorization stop a second bid', async () => {
  for (const abort of [false, true]) {
    const signal = new AbortController();
    let calls = 0;
    const provider = new InferHubProvider('secret', async () => {
      calls++;
      if (abort) signal.abort();
      return refusal();
    });
    await assert.rejects(provider.complete({ ...request, authorizeRetry: async () => abort }, signal.signal), {
      code: 'AI_CANCELLED',
      unbilled: true,
    });
    assert.equal(calls, 1);
  }
});

test('fixed InferHub models and other providers do not participate in adaptive bidding', async () => {
  for (const vendor of ['inferhub', 'openai']) {
    const calls = [];
    const provider = new InferHubProvider(
      'secret',
      async (_, init) => {
        calls.push(init);
        return refusal();
      },
      vendor,
    );
    await assert.rejects(attempt(provider, { ...request, model: { ...model, adaptiveBidding: vendor === 'openai' } }));
    assert.deepEqual(calls.map(price), [vendor === 'openai' ? levels[3].map(() => undefined) : levels[3]]);
  }
});
