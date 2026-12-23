const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readAiConfig } = require('../dist/ai/config');
const { InferHubProvider, MockProvider } = require('../dist/ai/providers');

const model = {
  id: 'vendor/approved', name: 'Approved', enabled: true, streaming: true,
  structuredOutput: true, streamUsageOption: true, outputParameter: 'max_completion_tokens',
  maxInputTokens: 1024, maxOutputTokens: 128, timeoutMs: 1000,
  inputMicrosPerMillion: 500000, outputMicrosPerMillion: 2000000,
};
const request = { model, messages: [{ role: 'user', content: 'example text' }] };

test('AI configuration rejects unapproved and incompatible routes without echoing config values', () => {
  const config = readAiConfig({
    JARVIS_AI_MODE: 'inferhub', JARVIS_AI_MODELS_JSON: JSON.stringify([model]),
    JARVIS_AI_ROUTES_JSON: '{"assistant_chat":"vendor/approved"}',
  });
  assert.equal(config.routes.assistant_chat, model.id);
  assert.equal(config.key, undefined);
  assert.throws(() => readAiConfig({
    JARVIS_AI_MODE: 'inferhub', JARVIS_AI_MODELS_JSON: JSON.stringify([{ ...model, streaming: false }]),
    JARVIS_AI_ROUTES_JSON: '{"assistant_chat":"vendor/approved"}',
  }), /compatible enabled model/);
  assert.throws(() => readAiConfig({ JARVIS_AI_ROUTES_JSON: '{"assistant_chat":"https://untrusted.example"}' }), error => {
    assert.equal(error.message, 'Invalid JARVIS_AI_ROUTES_JSON');
    return true;
  });
  assert.throws(() => readAiConfig({
    JARVIS_AI_MODE: 'inferhub', JARVIS_AI_MODELS_JSON: JSON.stringify([{ ...model, inputMicrosPerMillion: 0 }]),
  }), /bid ceilings/);
});

test('InferHub accepts bare IDs while still enforcing the configured allowlist', () => {
  const id = 'gemini-3.8-flash';
  const config = {
    JARVIS_AI_MODE: 'inferhub', JARVIS_AI_MODELS_JSON: JSON.stringify([{ ...model, id }]),
    JARVIS_AI_ROUTES_JSON: JSON.stringify({ assistant_chat: id }),
  };
  assert.equal(readAiConfig(config).routes.assistant_chat, id);
  assert.throws(() => readAiConfig({
    ...config, JARVIS_AI_ROUTES_JSON: JSON.stringify({ assistant_chat: 'other-model' }),
  }), /compatible enabled model/);
});

test('mock conforms to both completion and streaming contracts deterministically', async () => {
  const mock = new MockProvider(0);
  const signal = new AbortController().signal;
  const result = await mock.complete(request, signal);
  const events = [];
  for await (const event of mock.stream(request, signal)) events.push(event);
  assert.equal(events.filter(event => event.type === 'delta').map(event => event.text).join(''), result.text);
  assert.deepEqual(events.at(-1).usage, result.usage);
  assert.ok(result.usage.inputTokens > 0);
  assert.equal(mock.simulated, true);
});

test('InferHub uses fixed endpoint, capabilities and bid caps and parses confirmed usage', async () => {
  const calls = [];
  const provider = new InferHubProvider('test-fixture', async (url, options) => {
    calls.push({ url, options, payload: JSON.parse(options.body) });
    return Response.json({
      choices: [{ message: { content: '{"answer":"safe"}' } }],
      usage: { prompt_tokens: 42, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 11 }, cost: 0.00002 },
    });
  });
  const result = await provider.complete({
    ...request, structured: { name: 'answer', schema: { type: 'object' }, validate: () => true },
  }, new AbortController().signal);
  assert.equal(calls[0].url, 'https://api.inferhub.dev/v1/chat/completions');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers['x-max-input-price'], '0.500000');
  assert.equal(calls[0].options.headers['x-max-output-price'], '2.000000');
  assert.equal(calls[0].payload.max_completion_tokens, 128);
  assert.equal(calls[0].payload.response_format.type, 'json_schema');
  assert.ok(!Object.hasOwn(calls[0].payload, 'tools'));
  assert.deepEqual(result.usage, { inputTokens: 42, outputTokens: 9, cachedTokens: 11, confirmedMicros: 20 });
});

test('InferHub stream parses fragmented SSE, cumulative usage and error events', async () => {
  const createStream = pieces => new Response(new ReadableStream({
    start(controller) {
      const encoder = new TextEncoder();
      for (const piece of pieces) controller.enqueue(encoder.encode(piece));
      controller.close();
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
  const signal = new AbortController().signal;
  const events = [];
  const provider = new InferHubProvider('test-fixture', async (_url, options) => {
    assert.deepEqual(JSON.parse(options.body).stream_options, { include_usage: true });
    return createStream([
      ': heartbeat\r\n\r\nda', 'ta: {"choices":[{"delta":{"content":"Hello"}}]}\r\n\r\n',
      'data: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":1,"cost":"0.00001"}}\n\n',
      'data: [DONE]\n\n',
    ]);
  });
  for await (const event of provider.stream(request, signal)) events.push(event);
  assert.equal(events[0].text, 'Hello');
  assert.equal(events[1].usage.confirmedMicros, 10);
  const broken = new InferHubProvider('test-fixture', async () => createStream([
    'data: {"error":{"error_class":"upstream_timeout","message":"test-private-error"}}\n\n',
  ]));
  await assert.rejects(async () => {
    for await (const event of broken.stream(request, signal)) { void event; }
  }, error => error.code === 'AI_TIMEOUT' && !error.message.includes('test-private-error'));
  const partial = new InferHubProvider('test-fixture', async () => createStream([
    'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
  ]));
  await assert.rejects(async () => {
    for await (const event of partial.stream(request, signal)) { void event; }
  }, { code: 'INCOMPLETE_PROVIDER_STREAM', unbilled: false });
});

test('InferHub retries only documented unbilled capacity and catalog discovery is explicit', async () => {
  const signal = new AbortController().signal;
  let calls = 0;
  const retry = new InferHubProvider('test-fixture', async () => ++calls === 1
    ? Response.json({ error: { code: 'capacity_saturated' } }, { status: 429, headers: { 'retry-after': '0' } })
    : Response.json({ choices: [{ message: { content: 'Success' } }] }));
  assert.equal((await retry.complete(request, signal)).text, 'Success');
  assert.equal(calls, 2);
  calls = 0;
  const ambiguous = new InferHubProvider('test-fixture', async () => {
    calls++;
    return Response.json({ error: { message: 'authorization FixtureSecret and private prompt' } }, { status: 503 });
  });
  await assert.rejects(ambiguous.complete(request, signal), error => {
    assert.equal(error.code, 'PROVIDER_UNAVAILABLE');
    assert.equal(error.unbilled, false);
    assert.ok(!error.message.includes('FixtureSecret'));
    return true;
  });
  assert.equal(calls, 1);
  const catalog = new InferHubProvider(undefined, async (url, options) => {
    assert.equal(url, 'https://api.inferhub.dev/v1/models');
    assert.equal(options.headers, undefined);
    return Response.json({ data: [{ id: 'vendor/not-approved', secret: 'FixtureSecret' }] });
  });
  assert.deepEqual(await catalog.discover(signal), [{ id: 'vendor/not-approved' }]);
  await assert.rejects(catalog.complete(request, signal), { code: 'PROVIDER_UNAVAILABLE', unbilled: true });
});

test('an echoed key split across streaming frames never reaches the client', async()=>{
  const key='isolated-secret-token';
  const body=['ordinary text isolated-','secret-','token'].map(content=>
    'data: '+JSON.stringify({choices:[{delta:{content}}]})+'\n\n').join('')+'data: [DONE]\n\n';
  const adapter=new InferHubProvider(key,async()=>new Response(body,{headers:{'content-type':'text/event-stream'}}));
  let received='';
  await assert.rejects(async()=>{
    for await(const part of adapter.stream(request,AbortSignal.timeout(3000))) if(part.type==='delta')received+=part.text;
  },{code:'INVALID_PROVIDER_RESPONSE'});
  assert.equal(received,'ordinary text ');
});

test('InferHub accepts explicit DONE at clean EOF, without inferring completion from usage alone', async () => {
  for (const end of ['', '\n', '\r\n', '\n\n']) {
    const frames = [
      ':heartbeat\n\n',
      'data: {"choices":[{"delta":{"content":"Hello s"}}]}\r\n\r\n',
      'data: {"choices":[{"delta":null,"finish_reason":"stop"}]}\n\n',
      'data: {"choices":null,"usage":{"completion_tokens":64,"cost":0.000010}}\n\n',
      'data: [DO', 'NE]' + end,
    ];
    const provider = new InferHubProvider('secret', async () =>
      new Response(new ReadableStream({
        start(controller) {
          for (const frame of frames) controller.enqueue(new TextEncoder().encode(frame));
          controller.close();
        },
      }), { headers: { 'content-type': 'Text/Event-Stream; charset=utf-8' } }),
    );
    const events = [];
    const finishes = [];
    const input = { ...request, onFinish: (reason) => finishes.push(reason) };
    for await (const event of provider.stream(input, AbortSignal.timeout(2000))) events.push(event);
    assert.equal(events.map((e) => e.text).join(''), 'Hello s');
    assert.equal(events.find((e) => e.usage).usage.confirmedMicros, 10);
    assert.deepEqual(finishes, ['stop']);
  }
});

test('a complete JSON answer to an InferHub streaming POST is used once with normal redaction', async () => {
  let calls = 0;
  let content = 'Visible answer';
  let error;
  const provider = new InferHubProvider('test-private-key', async () => {
    calls++;
    return Response.json({
      error,
      choices: [{ message: { content, reasoning_content: 'private' }, finish_reason: 'untrusted-text' }],
      usage: { prompt_tokens: 150, completion_tokens: 64, cost: 0.000010 },
    });
  });
  const events = [];
  const read = async () => {
    const input = { ...request, onFinish: () => assert.fail('unexpected finish reason') };
    for await (const event of provider.stream(input, AbortSignal.timeout(2000))) events.push(event);
  };
  await read();
  assert.equal(calls, 1);
  assert.equal(events.find((e) => e.text).text, content);
  assert.equal(events.find((e) => e.usage).usage.confirmedMicros, 10);
  content = 'test-private-key';
  await assert.rejects(read(), { code: 'INVALID_PROVIDER_RESPONSE', unbilled: false });
  content = 'private';
  error = { code: null, message: 'untrusted-text' };
  await assert.rejects(read(), { code: 'INVALID_PROVIDER_RESPONSE', unbilled: false });
  assert.equal(calls, 3);
  assert.doesNotMatch(JSON.stringify(events), /private|untrusted/);
});
