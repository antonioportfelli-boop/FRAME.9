/**
 * Fake injected transports for tests. They never touch the network: each one
 * answers from a script of canned responses and records the descriptors it
 * received so tests can assert on them.
 */

export function scriptedTransport(script) {
  const calls = []
  const queue = Array.isArray(script) ? script.slice() : []
  return {
    calls,
    async request(descriptor) {
      calls.push(JSON.parse(JSON.stringify(descriptor)))
      const next = queue.length > 1 ? queue.shift() : queue[0]
      if (typeof next === 'function') return next(descriptor, calls.length)
      if (next instanceof Error) throw next
      return next
    },
  }
}

export function chatBody({ id = 'chatcmpl-fixture-1', model = 'gpt-4o-mini', content = 'Fixture reply.', finish = 'stop', toolCalls, usage } = {}) {
  const message = toolCalls ? { role: 'assistant', content: null, tool_calls: toolCalls } : { role: 'assistant', content }
  return {
    id,
    object: 'chat.completion',
    created: 1764374400,
    model,
    system_fingerprint: 'fp_fixture',
    choices: [{ index: 0, message, finish_reason: toolCalls ? 'tool_calls' : finish }],
    usage: usage ?? { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
  }
}

export function ok200(body, headers = {}) {
  return { status: 200, headers: { 'content-type': 'application/json', ...headers }, body }
}

export function status(code, headers = {}, body = { error: { type: 'fixture_error', code: `http_${code}`, message: 'fixture' } }) {
  return { status: code, headers, body }
}

export function embeddingsBody(count, dims = 8) {
  const data = []
  for (let i = 0; i < count; i += 1) {
    const v = new Array(dims).fill(0)
    v[i % dims] = 1
    data.push({ object: 'embedding', index: i, embedding: v })
  }
  return { object: 'list', model: 'text-embedding-3-small', data, usage: { prompt_tokens: count * 2, total_tokens: count * 2 } }
}

/** A transport that never resolves, for timeout tests. */
export function hangingTransport() {
  return {
    calls: 0,
    request() {
      this.calls += 1
      return new Promise(() => {})
    },
  }
}
