/**
 * Streaming mock: turns a chat.completion into a sequence of
 * `chat.completion.chunk` objects, delivered by a synchronous or async
 * iterator. No sockets, no timers. Includes an assembler that rebuilds a
 * completion from chunks, so tests can prove stream == non-stream.
 */
import { REASONS } from './reason-codes.mjs'
import { segment } from './tokenizer.mjs'

/** Split text into chunk-sized pieces of `piece` runs each (default 3 runs). */
export function splitForStream(text, piece = 3) {
  const runs = segment(typeof text === 'string' ? text : '')
  const size = Math.max(1, Math.floor(Number(piece) || 3))
  const out = []
  for (let i = 0; i < runs.length; i += size) {
    out.push(runs.slice(i, i + size).map((r) => r.text).join(''))
  }
  return out
}

function baseChunk(completion, index, delta, finishReason) {
  return {
    id: completion.id,
    object: 'chat.completion.chunk',
    created: completion.created,
    model: completion.model,
    system_fingerprint: completion.system_fingerprint,
    choices: [{ index, delta, finish_reason: finishReason ?? null, logprobs: null }],
  }
}

/** Build the full chunk list for a completion (all choices, in index order). */
export function buildChunks(completion, { piece = 3, includeUsage = false } = {}) {
  const chunks = []
  for (const choice of completion.choices ?? []) {
    const msg = choice.message ?? {}
    chunks.push(baseChunk(completion, choice.index, { role: 'assistant', content: '' }, null))
    if (Array.isArray(msg.tool_calls)) {
      msg.tool_calls.forEach((call, ti) => {
        chunks.push(baseChunk(completion, choice.index, { tool_calls: [{ index: ti, id: call.id, type: 'function', function: { name: call.function.name, arguments: '' } }] }, null))
        for (const part of splitForStream(call.function.arguments, piece)) {
          chunks.push(baseChunk(completion, choice.index, { tool_calls: [{ index: ti, function: { arguments: part } }] }, null))
        }
      })
    } else {
      for (const part of splitForStream(msg.content ?? '', piece)) {
        chunks.push(baseChunk(completion, choice.index, { content: part }, null))
      }
    }
    chunks.push(baseChunk(completion, choice.index, {}, choice.finish_reason))
  }
  if (includeUsage && completion.usage) {
    chunks.push({
      id: completion.id,
      object: 'chat.completion.chunk',
      created: completion.created,
      model: completion.model,
      system_fingerprint: completion.system_fingerprint,
      choices: [],
      usage: { ...completion.usage },
    })
  }
  return chunks
}

/**
 * Async iterator over chunks. `signal` (AbortSignal-like, injected) stops the
 * stream between chunks; the iterator then yields a final marker object
 * `{ aborted: true, reason: 'stream_aborted' }` and ends. Never throws.
 */
export function streamChunks(chunks, { signal } = {}) {
  const list = Array.isArray(chunks) ? chunks : []
  return {
    async *[Symbol.asyncIterator]() {
      for (const chunk of list) {
        if (signal?.aborted) {
          yield { aborted: true, reason: REASONS.STREAM_ABORTED }
          return
        }
        yield chunk
      }
    },
    *[Symbol.iterator]() {
      for (const chunk of list) {
        if (signal?.aborted) {
          yield { aborted: true, reason: REASONS.STREAM_ABORTED }
          return
        }
        yield chunk
      }
    },
  }
}

/** Encode chunks as Server-Sent Events text (what the real API would send). */
export function toSse(chunks) {
  const lines = []
  for (const c of chunks ?? []) lines.push(`data: ${JSON.stringify(c)}`, '')
  lines.push('data: [DONE]', '')
  return lines.join('\n')
}

/** Parse SSE text back into chunk objects. Malformed lines are skipped and counted. */
export function parseSse(text) {
  const chunks = []
  let malformed = 0
  let done = false
  for (const line of String(text ?? '').split('\n')) {
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (payload === '[DONE]') {
      done = true
      break
    }
    try {
      chunks.push(JSON.parse(payload))
    } catch {
      malformed += 1
    }
  }
  return { chunks, malformed, done }
}

/** Rebuild a chat.completion from chunks. Returns null when chunks are not a coherent stream. */
export function assembleChunks(chunks) {
  if (!Array.isArray(chunks) || chunks.length === 0) return null
  const first = chunks.find((c) => c && c.object === 'chat.completion.chunk')
  if (!first) return null
  const choices = new Map()
  let usage = null
  for (const c of chunks) {
    if (!c || c.object !== 'chat.completion.chunk' || c.id !== first.id) return null
    if (c.usage) usage = { ...c.usage }
    for (const ch of c.choices ?? []) {
      if (!choices.has(ch.index)) choices.set(ch.index, { index: ch.index, message: { role: 'assistant', content: '' }, finish_reason: null, logprobs: null, calls: [] })
      const acc = choices.get(ch.index)
      const d = ch.delta ?? {}
      if (typeof d.content === 'string') acc.message.content += d.content
      if (Array.isArray(d.tool_calls)) {
        for (const tc of d.tool_calls) {
          if (!acc.calls[tc.index]) acc.calls[tc.index] = { id: tc.id, type: 'function', function: { name: tc.function?.name ?? '', arguments: '' } }
          if (typeof tc.function?.arguments === 'string') acc.calls[tc.index].function.arguments += tc.function.arguments
        }
      }
      if (ch.finish_reason) acc.finish_reason = ch.finish_reason
    }
  }
  const out = [...choices.values()]
    .sort((a, b) => a.index - b.index)
    .map((acc) => {
      const message = acc.calls.length ? { role: 'assistant', content: null, tool_calls: acc.calls } : acc.message
      return { index: acc.index, message, finish_reason: acc.finish_reason, logprobs: null }
    })
  const result = {
    id: first.id,
    object: 'chat.completion',
    created: first.created,
    model: first.model,
    system_fingerprint: first.system_fingerprint,
    choices: out,
  }
  if (usage) result.usage = usage
  return result
}
