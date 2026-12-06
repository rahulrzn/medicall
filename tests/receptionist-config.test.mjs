import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadReceptionistConfig } from '../server/ai/config.mjs';
import { createReceptionist } from '../server/ai/receptionist.mjs';
import { openStore } from '../server/data.mjs';
import { createApp } from '../server/http.mjs';

const env = { MEDICALL_AI_MODE: 'synthetic_preview', OPENAI_API_KEY: 'test-key-not-live', OPENAI_MODEL: 'test-model' };
const localOllama = { MEDICALL_AI_MODE: 'synthetic_preview', MEDICALL_AI_PROVIDER: 'ollama', OLLAMA_MODEL: 'test-local-model' };
const remoteOllama = { ...localOllama, OLLAMA_BASE_URL: 'https://preview-gateway.test', OLLAMA_BEARER_TOKEN: 'test-gateway-token' };

test('preview metadata describes the configured provider and its existing prompt policy', () => {
  const fictionalPrompt = 'when are you open?';
  const variant = '  WHAT ARE THE CLINIC HOURS  ';
  for (const [profile, provider, egress, local] of [
    [env, 'openai', 'canonical_examples', false],
    [localOllama, 'ollama', 'loopback_fictional_prompts', true],
    [remoteOllama, 'ollama', 'canonical_examples', false],
  ]) {
    const config = loadReceptionistConfig({ host: '127.0.0.1', env: profile, fetchImpl: () => assert.fail('unexpected provider call') });
    assert.deepEqual(config.aiPreview, { provider, egress });
    assert.equal(Boolean(config.structuredTools), local);
    assert.equal(config.allowMessage(fictionalPrompt), local ? fictionalPrompt : undefined);
    assert.equal(config.allowMessage(variant), local ? variant : 'What are the clinic hours?');
  }
});

test('clinic exposes only valid preview fields and keeps the disabled response unchanged', async (context) => {
  const store = openStore(':memory:');
  context.after(() => store.close());
  const config = loadReceptionistConfig({ host: '127.0.0.1', env: remoteOllama, fetchImpl: () => assert.fail('unexpected provider call') });
  const receptionist = createReceptionist({ store, ...config });
  const clinic = store.directory();
  for (const [enabled, aiPreview, expected] of [
    [true, { ...config.aiPreview, ...remoteOllama }, { provider: 'ollama', egress: 'canonical_examples' }],
    [true, { provider: 'openai', egress: 'loopback_fictional_prompts' }, undefined],
    [true, { provider: remoteOllama.OLLAMA_BASE_URL, egress: 'canonical_examples' }, undefined],
    [false, { provider: 'ollama', egress: 'canonical_examples' }, undefined],
  ]) {
    const server = createApp({ store, receptionist: enabled ? receptionist : undefined, aiPreview });
    await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
    try {
      const root = `http://127.0.0.1:${server.address().port}`;
      const session = await fetch(`${root}/api/session`, {
        method: 'POST', headers: { Origin: root, 'Content-Type': 'application/json' }, body: '{}',
      });
      assert.equal(session.status, 200);
      const cookie = session.headers.get('set-cookie').split(';', 1)[0];
      await session.arrayBuffer();
      const response = await fetch(`${root}/api/clinic`, { headers: { Cookie: cookie } });
      assert.equal(response.status, 200);
      const directory = await response.json();
      const consentId = directory.aiPreview?.consentId;
      if (expected) assert.match(consentId, /^[a-f0-9-]{36}$/u);
      assert.deepEqual(directory, { ...clinic, aiAvailable: Boolean(expected), ...(expected && { aiPreview: { ...expected, consentId } }) });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  }
});

test('Ollama is a keyless explicit selection that never calls OpenAI after a model failure', async (context) => {
  const store = openStore(':memory:');
  context.after(() => store.close());
  const session = 'a'.repeat(64);
  store.createSession(session);
  const calls = [];
  const selected = { MEDICALL_AI_MODE: 'synthetic_preview', MEDICALL_AI_PROVIDER: 'ollama', OLLAMA_MODEL: 'qwen3:1.7b' };
  const config = loadReceptionistConfig({ host: '127.0.0.1', env: selected, async fetchImpl(url, { body }) {
    calls.push({ url: String(url), prompt: JSON.parse(body).messages.at(-1).content });
    throw new Error('Local endpoint is unavailable');
  } });
  const receptionist = createReceptionist({ store, ...config });
  const message = 'When does this dental office open?';
  assert.deepEqual(await receptionist.respond(session, { conversationId: 'a2da7e8f-ad9d-4309-8d30-bf6a6a88467c', message }), { kind: 'fallback' });
  assert.deepEqual(calls, [{ url: 'http://127.0.0.1:11434/api/chat', prompt: message }]);
  const remote = loadReceptionistConfig({ host: '127.0.0.1', env: { ...selected, OLLAMA_BASE_URL: 'https://remote.test', OLLAMA_BEARER_TOKEN: 'test-token' } });
  assert.equal(remote.allowMessage(message), undefined);
  assert.equal(remote.allowMessage('What are your hours?'), 'What are your hours?');
  assert.throws(() => loadReceptionistConfig({ host: '127.0.0.1', env: { ...selected, MEDICALL_AI_PROVIDER: 'typo' } }), /MEDICALL_AI_PROVIDER/u);
});

test('preview must be explicitly configured and restricted to local Node runtime', () => {
  assert.equal(loadReceptionistConfig({ host: '127.0.0.1', env: { OPENAI_API_KEY: env.OPENAI_API_KEY } }), null);
  assert.throws(() => loadReceptionistConfig({ host: '127.0.0.1', env: { MEDICALL_AI_MODE: 'unknown' } }), /Set MEDICALL_AI_MODE/);
  assert.throws(() => loadReceptionistConfig({ host: '127.0.0.1', env: { ...env, OPENAI_MODEL: '' } }), /OPENAI_API_KEY and OPENAI_MODEL/);
  assert.throws(() => loadReceptionistConfig({ host: '0.0.0.0', env }), /loopback/);
  assert.throws(() => loadReceptionistConfig({ host: '127.0.0.1', publicOrigin: 'https://example.test', env }), /loopback/);
});

test('configured provider receives only the canonical fictional prompt, never raw input or workspace records', async (context) => {
  const store = openStore(':memory:');
  context.after(() => store.close());
  const session = 'a'.repeat(64);
  store.createSession(session);
  const requests = [];
  const config = loadReceptionistConfig({ host: '127.0.0.1', env, async fetchImpl(_url, { body }) {
    requests.push(JSON.parse(body));
    return Response.json({ output: [] });
  } });
  const receptionist = createReceptionist({ store, ...config });
  const ask = (message) => receptionist.respond(session, { conversationId: 'a2da7e8f-ad9d-4309-8d30-bf6a6a88467c', message });
  for (const message of ['My name is Sample Guest.', 'When do you open, Sample Guest?', 'What are the clinic hours? Also book a visit.']) {
    assert.deepEqual(await ask(message), { kind: 'fallback' });
  }
  assert.equal(requests.length, 0);
  await ask('  WHAT ARE THE CLINIC HOURS  ');
  assert.equal(requests.length, 1);
  assert.deepEqual(requests[0].input, [{ role: 'user', content: 'What are the clinic hours?' }]);
  assert.doesNotMatch(JSON.stringify(requests), /Sample Guest|00000000|appointmentId/u);
});
