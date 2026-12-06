import { addAbortListener } from 'node:events';

const maxBytes = 64 * 1024;
const namePattern = /^[a-zA-Z0-9_-]{1,64}$/u;
const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*){0,3}(?::[A-Za-z0-9][A-Za-z0-9._-]*)?$/u;
const record = (value) => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function nativeRequest({ instructions, input, tools, history }) {
  if (typeof instructions !== 'string' || !Array.isArray(input) || input.length > 9 ||
      !Array.isArray(tools) || tools.length > 12) throw new Error();
  const messages = [{ role: 'system', content: instructions }];
  if (!Array.isArray(history) || history.length > 4 || history.some((entry) =>
    typeof entry?.user !== 'string' || entry.user.length > 500 || typeof entry.assistant !== 'string' || entry.assistant.length > 500)) throw new Error();
  for (const { user, assistant } of history) messages.push({ role: 'user', content: user }, { role: 'assistant', content: assistant });
  const firstTurn = messages.length;
  const pending = new Map();
  let count = 0;
  for (const item of input) {
    if (item?.role === 'user' && typeof item.content === 'string' && messages.length === firstTurn) {
      messages.push({ role: 'user', content: item.content });
    } else if (item?.type === 'function_call' && namePattern.test(item.name) && typeof item.call_id === 'string' && !pending.has(item.call_id)) {
      const args = typeof item.arguments === 'string' && JSON.parse(item.arguments);
      if (!record(args) || count >= 4 || messages.length <= firstTurn) throw new Error();
      let assistant = messages.at(-1);
      if (assistant.role !== 'assistant') {
        if (pending.size) throw new Error();
        assistant = { role: 'assistant', content: '', tool_calls: [] };
        messages.push(assistant);
      }
      assistant.tool_calls.push({ type: 'function', function: { name: item.name, arguments: args } });
      pending.set(item.call_id, item.name);
      count += 1;
    } else if (item?.type === 'function_call_output' && typeof item.output === 'string' && pending.has(item.call_id)) {
      if (pending.keys().next().value !== item.call_id) throw new Error();
      messages.push({ role: 'tool', tool_name: pending.get(item.call_id), content: item.output });
      pending.delete(item.call_id);
    } else {
      throw new Error();
    }
  }
  if (pending.size || messages.length <= firstTurn) throw new Error();
  const nativeTools = tools.map(({ type, name, description, parameters }) => {
    if (type !== 'function' || typeof name !== 'string' || !namePattern.test(name) ||
        typeof description !== 'string' || !record(parameters)) throw new Error();
    return { type: 'function', function: { name, description, parameters } };
  });
  return { messages, tools: nativeTools, count };
}

async function readChat(response, signal, offset) {
  if (!response.ok || response.redirected || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new Error();
  }
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const listener = addAbortListener(signal, cancel);
  let bytes = 0;
  const chunks = [];
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new Error();
      chunks.push(value);
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    listener[Symbol.dispose]();
    reader.releaseLock();
  }
  const chat = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)));
  if (chat?.done !== true || chat.error || (chat.done_reason && chat.done_reason !== 'stop') ||
      chat.message?.role !== 'assistant') throw new Error();
  const calls = chat.message.tool_calls ?? [];
  if (!Array.isArray(calls) || calls.length + offset > 4) throw new Error();
  return calls.map((call, index) => {
    const { name, arguments: args } = call?.function ?? {};
    if (typeof name !== 'string' || !namePattern.test(name) || !record(args)) throw new Error();
    const argumentsJson = JSON.stringify(args);
    if (argumentsJson.length > 512) throw new Error();
    return { type: 'function_call', call_id: `ollama_${offset + index}`, name, arguments: argumentsJson };
  });
}

export function createOllamaProvider({ baseUrl = 'http://127.0.0.1:11434', model, token, fetchImpl = fetch, timeoutMs = 8000 } = {}) {
  const base = typeof baseUrl === 'string' && URL.parse(baseUrl);
  const isLoopback = Boolean(base && ['127.0.0.1', '[::1]'].includes(base.hostname));
  if (!base || base.username || base.password || base.search || base.hash || base.pathname !== '/' ||
      (base.protocol !== 'https:' && (base.protocol !== 'http:' || !isLoopback))) {
    throw new Error('Ollama requires a bare loopback HTTP or operator-owned HTTPS origin.');
  }
  if ((!isLoopback || token) && (base.protocol !== 'https:' || typeof token !== 'string' ||
      token.length > 1024 || !/^[a-zA-Z0-9._~+/-]+={0,2}$/u.test(token))) throw new Error('Set an Ollama bearer token for HTTPS gateway access.');
  if (typeof model !== 'string' || model.length > 160 || !modelPattern.test(model) || /(?:^|[.:/_-])cloud(?:$|[.:/_-])/iu.test(model)) {
    throw new Error('Set OLLAMA_MODEL to an explicit local model name, not a cloud tag.');
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) throw new Error('Invalid Ollama timeout.');
  const endpoint = new URL('/api/chat', base);
  const headers = { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) };

  return {
    isLoopback,
    async generate({ instructions, input, tools, signal, history = [] } = {}) {
      if (signal?.aborted) throw new Error('Ollama request cancelled.');
      let body;
      let count;
      try {
        const native = nativeRequest({ instructions, input, tools, history });
        count = native.count;
        body = JSON.stringify({ model, messages: native.messages, tools: native.tools, stream: false, think: false,
          options: { temperature: 0, num_ctx: 3072, num_predict: 256 } });
        if (Buffer.byteLength(body) > 16 * 1024) throw new Error();
      } catch {
        throw new Error('Invalid Ollama request.');
      }
      const controller = new AbortController();
      let timer;
      let abortListener;
      const interrupted = new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Ollama request timed out.')), timeoutMs);
        if (signal) abortListener = addAbortListener(signal, () => reject(new Error('Ollama request cancelled.')));
      });
      async function request() {
        try {
          const response = await fetchImpl(endpoint, { method: 'POST', redirect: 'error', headers, body, signal: controller.signal });
          return await readChat(response, controller.signal, count);
        } catch {
          throw new Error('Ollama request failed.');
        }
      }
      try {
        return await Promise.race([interrupted, request()]);
      } finally {
        clearTimeout(timer);
        abortListener?.[Symbol.dispose]();
        controller.abort();
      }
    },
  };
}
