const { test } = require('node:test');
const assert = require('node:assert/strict');
const { InferHubProvider } = require('../dist/ai/providers');
const { inferhubBidDefaults } = require('../dist/ai/bids');

const model = {
  id: 'local/test',
  timeoutMs: 15000,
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
    [() => refusal({ code: 'rate_limit' }, 429), 'PROVIDER_RATE_LIMITED'],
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
  await assert.rejects(attempt(provider), { code: 'PROVIDER_SATURATED' });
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

test('InferHub retries an error_class capacity refusal under the same price, signal and authorization', async () => {
  for (const adaptiveBidding of [false, true]) {
    const calls = [];
    let authorized = 0;
    const provider = new InferHubProvider('secret', async (_, init) => {
      calls.push(init);
      if (calls.length === 1)
        return Response.json(
          { error: { error_class: 'capacity_saturated' } },
          {
            status: 429,
            headers: { 'retry-after': new Date(Date.now() - 1000).toUTCString() },
          },
        );
      return Response.json({ choices: [{ message: { content: 'OK' } }] });
    });
    const answer = await attempt(provider, {
      ...request,
      model: { ...model, adaptiveBidding },
      authorizeRetry: async () => {
        authorized++;
        return true;
      },
    });
    assert.equal(answer.text, 'OK');
    assert.equal(authorized, 1);
    assert.equal(calls.length, 2);
    assert.deepEqual(price(calls[0]), price(calls[1]));
    assert.equal(calls[0].signal, calls[1].signal);
    assert.equal(calls[0].body, calls[1].body);
  }
});

test('unknown and limited requests, long waits, mixed signals and possibly billed 429s do not get replayed', async () => {
  const full = { error: { code: 'capacity_saturated' } };
  for (const [body, wait, expected] of [
    [{ error: { message: 'private' } }, '0', 'PROVIDER_BUSY'],
    [{ error: { error_class: 'rate_limit' } }, '0', 'PROVIDER_RATE_LIMITED'],
    [{ error: { code: 'rate_limit_exceeded' } }, '0', 'PROVIDER_RATE_LIMITED'],
    [full, '60', 'PROVIDER_SATURATED'],
    [full, '1', 'PROVIDER_SATURATED'],
    [full, 'not-a-time', 'PROVIDER_SATURATED'],
    [{ ...full, usage: { cost: 0.01 } }, '0', 'INVALID_PROVIDER_RESPONSE'],
    [{ error: { code: 'capacity_saturated', error_class: 'rate_limit' } }, '0', 'INVALID_PROVIDER_RESPONSE'],
  ]) {
    let calls = 0;
    const provider = new InferHubProvider('secret', async () => {
      calls++;
      return Response.json(body, { status: 429, headers: { 'retry-after': wait } });
    });
    await assert.rejects(attempt(provider, { ...request, model: { ...model, timeoutMs: 500 } }), {
      code: expected,
      unbilled: expected !== 'INVALID_PROVIDER_RESPONSE',
    });
    assert.equal(calls, 1);
  }
});

test('a limit inside an accepted stream cannot trigger fallback or release the budget hold', async () => {
  let calls = 0;
  const provider = new InferHubProvider('secret', async () => {
    calls++;
    return new Response('data: {"error":{"code":"rate_limit"}}\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  });
  await assert.rejects(
    async () => {
      for await (const event of provider.stream(request, deadline())) assert.fail(event.type);
    },
    { code: 'PROVIDER_RATE_LIMITED', unbilled: false },
  );
  assert.equal(calls, 1);
});

test('422 field diagnostics are allowlisted and never authorize another bid or a budget release', async () => {
  const privateText = 'sensitive-api-key-or-prompt';
  for (const [payload, field, decision] of [
    [{ detail: [{ loc: ['body', 'model'], msg: privateText, input: privateText }] }, 'model rejected', 'uncertain'],
    [
      { error: { code: 'unsupported_parameter', param: 'max_tokens', message: privateText } },
      'max_tokens unsupported',
      'refused',
    ],
    [
      { detail: [{ loc: ['body', 'max_completion_tokens'], type: 'missing' }] },
      'max_completion_tokens required',
      'uncertain',
    ],
    [{ detail: [{ loc: [privateText], msg: privateText }] }, 'without a recognized field', 'uncertain'],
    [{ error: { code: 'invalid_request' }, usage: { cost: 1 } }, 'possible usage', 'uncertain'],
    [{ error: { code: 'rate_limit', error_class: 'capacity_saturated' } }, 'Conflicting', 'uncertain'],
    [null, 'without a recognized field', 'uncertain'],
  ]) {
    const exchanges = [];
    const provider = new InferHubProvider(privateText, async () => Response.json(payload, { status: 422 }));
    await assert.rejects(attempt(provider, { ...request, onExchange: (x) => exchanges.push(x) }), (error) => {
      assert.equal(error.unbilled, false);
      assert.ok(error.adminHint.includes(field));
      assert.doesNotMatch(JSON.stringify([error, exchanges]), new RegExp(privateText));
      return true;
    });
    assert.equal(exchanges.length, 1);
    assert.equal(exchanges[0].status, 422);
    assert.equal(exchanges[0].decision, decision);
    assert.ok(exchanges[0].hint.includes(field));
  }
});

test('a rate limit exposes a bounded wait hint without retrying', async () => {
  const exchanges = [];
  const provider = new InferHubProvider('fixture', async () =>
    Response.json({ error: { code: 'rate_limit' } }, { status: 429, headers: { 'Retry-After': '45' } }),
  );
  await assert.rejects(attempt(provider, { ...request, onExchange: (x) => exchanges.push(x) }), {
    code: 'PROVIDER_RATE_LIMITED',
  });
  assert.equal(exchanges.length, 1);
  assert.match(exchanges[0].hint, /45 seconds/);
});

test('a rate limit inside HTTP 200 is diagnosed but cannot release funds or replay a completion', async () => {
  const exchanges = [];
  const provider = new InferHubProvider('fixture', async () => Response.json({ error: { code: 'rate_limit' } }));
  await assert.rejects(attempt(provider, { ...request, onExchange: (x) => exchanges.push(x) }), {
    code: 'PROVIDER_RATE_LIMITED',
    unbilled: false,
  });
  assert.deepEqual(
    exchanges.map((item) => item.decision),
    ['accepted'],
  );
});
