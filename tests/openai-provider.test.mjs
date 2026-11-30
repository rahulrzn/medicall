import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOpenAIProvider } from '../server/ai/providers/openai.mjs';

const apiKey = 'synthetic-credential-not-a-real-key';
const model = 'synthetic-model';
const instructions = 'Use only fictional Medicall data.';
const input = [{ role: 'user', content: 'Are there demo slots today?' }];
const tools = [{
  type: 'function',
  name: 'list_demo_slots',
  description: 'List available fictional appointments.',
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false },
  strict: true,
}];

test('posts the exact Responses wire format and replays full output items', async () => {
  const firstOutput = [
    { type: 'reasoning', id: 'rs_demo', summary: [], encrypted_content: 'opaque-reasoning' },
    { type: 'function_call', id: 'fc_demo', call_id: 'call_demo', name: 'list_demo_slots', arguments: '{ }', status: 'completed' },
  ];
  const finalOutput = [{
    type: 'message', id: 'msg_demo', role: 'assistant', status: 'completed',
    content: [{ type: 'output_text', text: '10:00 is available.', annotations: [] }],
  }];
  const requests = [];
  const provider = createOpenAIProvider({
    apiKey,
    model,
    baseUrl: 'https://elsewhere.invalid',
    fetchImpl: async (url, { signal, body, ...options }) => {
      assert.ok(signal instanceof AbortSignal);
      assert.equal(signal.aborted, false);
      requests.push({ url, ...options, body: JSON.parse(body) });
      return Response.json({
        id: 'resp_demo', status: 'completed', error: null, incomplete_details: null,
        output: requests.length === 1 ? firstOutput : finalOutput,
        usage: { output_tokens: 20 },
      });
    },
  });

  const proposed = await provider.generate({ instructions, input, tools, store: true });
  assert.deepEqual(proposed, firstOutput);
  const toolResult = { type: 'function_call_output', call_id: proposed[1].call_id, output: JSON.stringify(['10:00']) };
  assert.deepEqual(await provider.generate({ instructions, input: [...input, ...proposed, toolResult], tools }), finalOutput);

  const expectedRequest = (turnInput) => ({
    url: 'https://api.openai.com/v1/responses',
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: {
      model, instructions, input: turnInput, tools,
      store: false, stream: false, parallel_tool_calls: false,
      max_output_tokens: 2048, include: ['reasoning.encrypted_content'],
    },
  });
  assert.deepEqual(requests, [expectedRequest(input), expectedRequest([...input, ...firstOutput, toolResult])]);
});

test('passes model proposals through as data even when their names or arguments are untrusted', async () => {
  const output = [{ type: 'function_call', id: 'fc_untrusted', call_id: 'call_untrusted', name: 'not_allowlisted', arguments: 'not JSON' }];
  const provider = createOpenAIProvider({ apiKey, model, fetchImpl: async () => Response.json({ status: 'completed', output }) });
  assert.deepEqual(await provider.generate({ input, tools }), output);
});

test('missing key or explicit model disables generation without a request', async () => {
  let requests = 0;
  const fetchImpl = async () => { requests += 1; };
  for (const config of [{ model }, { apiKey }, { apiKey: ' ', model }, { apiKey, model: ' ' }]) {
    const provider = createOpenAIProvider({ ...config, fetchImpl });
    await assert.rejects(provider.generate({ input }), { message: 'AI provider is not configured.' });
  }
  assert.equal(requests, 0);
});

test('requires app-defined Responses function tools before sending a request', async () => {
  let requests = 0;
  const provider = createOpenAIProvider({ apiKey, model, fetchImpl: async () => { requests += 1; } });
  for (const invalidTools of [[{ type: 'web_search' }], [{ type: 'function', function: { name: 'nested' } }]]) {
    await assert.rejects(provider.generate({ input, tools: invalidTools }), { message: 'Invalid AI provider request.' });
  }
  await assert.rejects(provider.generate({ input: {} }), { message: 'Invalid AI provider request.' });
  assert.equal(requests, 0);
});

test('bounds configurable timeouts', () => {
  for (const timeoutMs of [0, -1, 1.5, Infinity, 30_001]) {
    assert.throws(() => createOpenAIProvider({ timeoutMs }), { message: 'Invalid AI provider timeout.' });
  }
});

test('fails closed without exposing upstream error bodies, IDs, or exception causes', async (context) => {
  const cases = {
    'transport failure': () => { throw new Error(`upstream included ${apiKey}`); },
    'HTTP failure': () => Response.json({ error: { message: apiKey } }, { status: 401, headers: { 'x-request-id': 'private-id' } }),
    'redirect': () => Response.redirect('https://elsewhere.invalid'),
    'malformed JSON': () => new Response(`invalid ${apiKey}`),
    'malformed output': () => Response.json({ status: 'completed', output: [null] }),
    'non-array output': () => Response.json({ status: 'completed', output: { private: apiKey } }),
    'incomplete turn': () => Response.json({ status: 'incomplete', output: [{ type: 'function_call' }] }),
    'provider error on success status': () => Response.json({ status: 'completed', error: { message: apiKey }, output: [] }),
  };
  for (const [name, response] of Object.entries(cases)) {
    await context.test(name, async () => {
      let requests = 0;
      const provider = createOpenAIProvider({ apiKey, model, fetchImpl: async () => { requests += 1; return response(); } });
      await assert.rejects(provider.generate({ input }), (error) => {
        assert.equal(error.message, 'AI provider request failed.');
        assert.equal(error.cause, undefined);
        assert.deepEqual(Object.keys(error), []);
        return true;
      });
      assert.equal(requests, 1);
    });
  }
});

test('caps cumulative response bytes and cancels an oversized body', { timeout: 1000 }, async () => {
  let bodyCancelled = false;
  const chunk = new Uint8Array(128 * 1024);
  const body = new ReadableStream({
    pull(controller) { controller.enqueue(chunk); },
    cancel() { bodyCancelled = true; },
  });
  const provider = createOpenAIProvider({ apiKey, model, fetchImpl: async () => new Response(body) });
  await assert.rejects(provider.generate({ input }), { message: 'AI provider request failed.' });
  assert.equal(bodyCancelled, true);
});

test('does not fetch when the caller has already aborted', async () => {
  let requests = 0;
  const signal = AbortSignal.abort(new Error(apiKey));
  const provider = createOpenAIProvider({ apiKey, model, fetchImpl: async () => { requests += 1; } });
  await assert.rejects(provider.generate({ input, signal }), { message: 'AI provider request cancelled.' });
  assert.equal(requests, 0);
});

test('caller abort rejects promptly and aborts the transport without forwarding the abort reason', { timeout: 1000 }, async () => {
  const controller = new AbortController();
  let transportSignal;
  const provider = createOpenAIProvider({ apiKey, model, fetchImpl: (_url, { signal }) => {
    transportSignal = signal;
    return new Promise(() => {});
  } });
  const result = provider.generate({ input, signal: controller.signal });
  const reason = new Error(apiKey);
  controller.abort(reason);
  await assert.rejects(result, { message: 'AI provider request cancelled.' });
  assert.equal(transportSignal.aborted, true);
  assert.notEqual(transportSignal.reason, reason);
});

test('deadline covers both fetching headers and reading the body', { timeout: 1000 }, async (context) => {
  for (const pendingStage of ['headers', 'body']) {
    await context.test(pendingStage, async () => {
      let transportSignal;
      let bodyCancelled = false;
      const provider = createOpenAIProvider({ apiKey, model, timeoutMs: 20, fetchImpl: (_url, { signal }) => {
        transportSignal = signal;
        if (pendingStage === 'headers') return new Promise(() => {});
        return new Response(new ReadableStream({ cancel() { bodyCancelled = true; } }));
      } });
      await assert.rejects(provider.generate({ input }), { message: 'AI provider request timed out.' });
      assert.equal(transportSignal.aborted, true);
      if (pendingStage === 'body') assert.equal(bodyCancelled, true);
    });
  }
});
