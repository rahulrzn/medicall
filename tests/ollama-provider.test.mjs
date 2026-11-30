import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createOllamaProvider } from '../server/ai/providers/ollama.mjs';

const tools = [{ type: 'function', name: 'get_clinic_hours', description: 'Read published hours', strict: true,
  parameters: { type: 'object', properties: {}, required: [], additionalProperties: false } }];
const turn = { instructions: 'Clinic facts only.', input: [{ role: 'user', content: 'Are you open?' }], tools };
const chat = (toolCalls = []) => Response.json({ done: true, done_reason: 'stop', message: {
  role: 'assistant', content: 'Untrusted text', thinking: 'Never return thinking', tool_calls: toolCalls,
} });

test('calls native Ollama chat, relays structured results and ignores model prose', async () => {
  const requests = [];
  const { generate } = createOllamaProvider({ model: 'qwen3:1.7b', async fetchImpl(url, request) {
    requests.push({ url: String(url), ...request, body: JSON.parse(request.body) });
    return requests.length <= 2 ? chat([{ function: { name: 'get_clinic_hours', arguments: {} } }]) : chat();
  } });
  const [first] = await generate(turn);
  const draft = [...turn.input, first, { type: 'function_call_output', call_id: first.call_id, output: '{"text":"Verified hours"}' }];
  const [second] = await generate({ ...turn, input: draft });
  assert.notEqual(first.call_id, second.call_id);
  assert.equal(first.name, 'get_clinic_hours');
  assert.equal(first.arguments, '{}');
  assert.deepEqual(await generate({ ...turn, input: [...draft, second, { type: 'function_call_output', call_id: second.call_id, output: 'Result' }] }), []);
  assert.equal(requests[0].url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(requests[0].method, 'POST');
  assert.equal(requests[0].redirect, 'error');
  assert.equal(requests[0].body.stream, false);
  assert.equal(requests[0].body.think, false);
  assert.equal(requests[0].body.model, 'qwen3:1.7b');
  assert.equal(requests[0].headers.Authorization, undefined);
  assert.deepEqual(requests[0].body.tools[0], { type: 'function', function: {
    name: tools[0].name, description: tools[0].description, parameters: tools[0].parameters,
  } });
  assert.deepEqual(requests[1].body.messages, [
    { role: 'system', content: 'Clinic facts only.' }, ...turn.input,
    { role: 'assistant', content: '', tool_calls: [{ type: 'function', function: { name: first.name, arguments: {} } }] },
    { role: 'tool', tool_name: first.name, content: '{"text":"Verified hours"}' },
  ]);
});

test('requires local models and operator-authenticated TLS for remote endpoints', async () => {
  for (const baseUrl of ['http://example.invalid', 'http://127.0.0.1/path', 'http://token@127.0.0.1', 'https://remote.invalid/?token=secret']) {
    assert.throws(() => createOllamaProvider({ baseUrl, model: 'qwen3:1.7b' }), /Ollama/u);
  }
  assert.throws(() => createOllamaProvider({ baseUrl: 'https://remote.invalid', model: 'qwen3:1.7b' }), /token/u);
  assert.throws(() => createOllamaProvider({ model: 'gpt-oss:120b-cloud' }), /local model/u);
  const { generate } = createOllamaProvider({ baseUrl: 'https://model.example.test', model: 'qwen3:1.7b', token: 'test-only-token',
    async fetchImpl(url, request) {
      assert.equal(String(url), 'https://model.example.test/api/chat');
      assert.equal(request.headers.Authorization, 'Bearer test-only-token');
      return chat();
    } });
  await generate(turn);
});

test('fails closed on a malformed, unbounded, incomplete or unavailable response', async () => {
  for (const fetchImpl of [
    async () => { throw new Error('upstream detail'); },
    async () => new Response('upstream detail', { status: 502 }),
    async () => chat([{ function: { name: 'get_clinic_hours', arguments: 'not an object' } }]),
    async () => Response.json({ done: false, message: { role: 'assistant' } }),
    async () => Response.json({ done: true, done_reason: 'length', message: { role: 'assistant' } }),
    async () => Response.json({ done: true, message: { role: 'assistant', content: ' '.repeat(70_000) } }),
  ]) {
    const { generate } = createOllamaProvider({ model: 'qwen3:1.7b', fetchImpl });
    await assert.rejects(generate(turn), { message: 'Ollama request failed.' });
  }
});

test('deadline and caller cancellation abort transport without leaking the reason', async () => {
  const signals = [];
  const { generate } = createOllamaProvider({ model: 'qwen3:1.7b', timeoutMs: 20, async fetchImpl(_url, { signal }) {
    signals.push(signal);
    return new Promise(() => {});
  } });
  const controller = new AbortController();
  const pending = generate({ ...turn, signal: controller.signal });
  controller.abort(new Error('sensitive reason'));
  await assert.rejects(pending, { message: 'Ollama request cancelled.' });
  assert.equal(signals[0].aborted, true);
  await assert.rejects(generate(turn), { message: 'Ollama request timed out.' });
  assert.equal(signals[1].aborted, true);
});
