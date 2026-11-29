/**
 * Deterministic token estimator.
 *
 * This is an estimate, not a BPE tokenizer. It splits text into word, number,
 * punctuation and whitespace runs and charges each run a cost that tracks the
 * typical ~4 characters per token ratio of English text, with a higher rate
 * for non-ASCII letters (Estonian diacritics, Cyrillic, CJK) which BPE
 * vocabularies tend to split more finely. The same input always yields the
 * same count, which is what the budget and ledger need.
 */

/* Per-message framing overhead used by chat formats (role marker + separators). */
export const MESSAGE_OVERHEAD_TOKENS = 4
/* Tokens added once to prime the assistant reply. */
export const REPLY_PRIMER_TOKENS = 3
/* Overhead per tool definition (name, description wrapper, schema framing). */
export const TOOL_OVERHEAD_TOKENS = 8

const RUN_RE = /(\s+)|([A-Za-z]+)|(\d+)|([\u00C0-\u024F\u0400-\u04FF]+|[A-Za-z\u00C0-\u024F]+)|([\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF])|([^\sA-Za-z\d])/gu

function costOfAsciiWord(len) {
  if (len <= 4) return 1
  return Math.ceil(len / 4)
}

/**
 * Split text into runs. Exported for tests and for the streaming mock which
 * uses the same segmentation to cut chunks.
 */
export function segment(text) {
  const out = []
  if (typeof text !== 'string' || text.length === 0) return out
  RUN_RE.lastIndex = 0
  let m
  while ((m = RUN_RE.exec(text)) !== null) {
    if (m[1]) out.push({ kind: 'space', text: m[1] })
    else if (m[2]) out.push({ kind: 'word', text: m[2] })
    else if (m[3]) out.push({ kind: 'number', text: m[3] })
    else if (m[4]) out.push({ kind: 'word_intl', text: m[4] })
    else if (m[5]) out.push({ kind: 'cjk', text: m[5] })
    else if (m[6]) out.push({ kind: 'punct', text: m[6] })
  }
  return out
}

export function estimateTextTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  let total = 0
  let prevSpace = false
  for (const run of segment(text)) {
    switch (run.kind) {
      case 'space':
        // Single spaces fold into the next word; long runs (indentation) cost extra.
        total += run.text.length > 1 ? Math.ceil(run.text.length / 4) : 0
        prevSpace = true
        continue
      case 'word':
        total += costOfAsciiWord(run.text.length)
        break
      case 'number':
        total += Math.ceil(run.text.length / 3)
        break
      case 'word_intl':
        total += Math.max(1, Math.ceil(run.text.length / 2.5))
        break
      case 'cjk':
        total += 1
        break
      case 'punct':
        total += 1
        break
      default:
        total += 1
    }
    prevSpace = false
  }
  return prevSpace ? total : total
}

function contentToText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part === 'object' && typeof part.text === 'string' ? part.text : ''))
      .join('\n')
  }
  return ''
}

export function estimateMessageTokens(message) {
  if (!message || typeof message !== 'object') return 0
  let total = MESSAGE_OVERHEAD_TOKENS
  total += estimateTextTokens(contentToText(message.content))
  if (typeof message.name === 'string') total += estimateTextTokens(message.name) + 1
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      total += 3
      total += estimateTextTokens(call?.function?.name ?? '')
      total += estimateTextTokens(call?.function?.arguments ?? '')
    }
  }
  if (typeof message.tool_call_id === 'string') total += 2
  return total
}

export function estimateToolsTokens(tools) {
  if (!Array.isArray(tools)) return 0
  let total = 0
  for (const tool of tools) {
    const fn = tool?.function
    if (!fn) continue
    total += TOOL_OVERHEAD_TOKENS
    total += estimateTextTokens(fn.name ?? '')
    total += estimateTextTokens(fn.description ?? '')
    total += estimateTextTokens(JSON.stringify(fn.parameters ?? {}))
  }
  return total
}

/** Estimated prompt tokens for a full chat request. */
export function estimatePromptTokens({ messages, tools } = {}) {
  const list = Array.isArray(messages) ? messages : []
  let total = REPLY_PRIMER_TOKENS
  for (const m of list) total += estimateMessageTokens(m)
  total += estimateToolsTokens(tools)
  return total
}

/** Truncate text so that its estimate does not exceed maxTokens. Cuts on run boundaries. */
export function truncateToTokens(text, maxTokens) {
  if (typeof text !== 'string') return ''
  const limit = Math.max(0, Math.floor(Number(maxTokens) || 0))
  if (estimateTextTokens(text) <= limit) return text
  let out = ''
  for (const run of segment(text)) {
    const candidate = out + run.text
    if (estimateTextTokens(candidate) > limit) break
    out = candidate
  }
  return out.trimEnd()
}
