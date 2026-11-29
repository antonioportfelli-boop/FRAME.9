/**
 * Deterministic chat-completion mock.
 *
 * Output is a pure function of (seed, model, canonical redacted messages,
 * tools, tool_choice, sampling parameters). No clock, no Math.random, no
 * network. The returned object has the OpenAI `chat.completion` shape so
 * downstream code can be exercised without a live API.
 */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { detectConversationLanguage } from './language.mjs'
import { createPrng, deriveSeed } from './prng.mjs'
import { redactDeep } from './secrets.mjs'
import { chooseTool, mockToolCall } from './tools.mjs'
import { estimatePromptTokens, estimateTextTokens, truncateToTokens } from './tokenizer.mjs'

export const MOCK_CREATED_DEFAULT = 0

const BANK = Object.freeze({
  en: Object.freeze({
    openers: Object.freeze(['Here is a short answer.', 'Understood.', 'Summary first.', 'Working from your message.', 'A deterministic reply follows.']),
    subjects: Object.freeze(['The plan', 'This step', 'The request', 'The draft', 'The review', 'The outline', 'The checklist']),
    verbs: Object.freeze(['covers', 'tracks', 'groups', 'clarifies', 'lists', 'orders', 'highlights']),
    objects: Object.freeze(['the main points', 'the open questions', 'the next actions', 'the known risks', 'the agreed scope', 'the key dates', 'the owners']),
    tails: Object.freeze(['in order.', 'briefly.', 'for review.', 'without guessing.', 'as asked.', 'clearly.']),
    topic: 'Topic',
    toolLead: 'Calling a tool to continue.',
    afterTool: 'The tool returned a result; summarising it.',
  }),
  et: Object.freeze({
    openers: Object.freeze(['Siin on lühike vastus.', 'Selge.', 'Kõigepealt kokkuvõte.', 'Lähtun sinu sõnumist.', 'Järgneb deterministlik vastus.']),
    subjects: Object.freeze(['Plaan', 'See samm', 'Päring', 'Mustand', 'Ülevaade', 'Kava', 'Kontrollnimekiri']),
    verbs: Object.freeze(['hõlmab', 'jälgib', 'rühmitab', 'täpsustab', 'loetleb', 'järjestab', 'toob esile']),
    objects: Object.freeze(['peamised punktid', 'lahtised küsimused', 'järgmised sammud', 'teadaolevad riskid', 'kokkulepitud ulatuse', 'olulised kuupäevad', 'vastutajad']),
    tails: Object.freeze(['järjekorras.', 'lühidalt.', 'ülevaatuseks.', 'oletamata.', 'nagu palutud.', 'selgelt.']),
    topic: 'Teema',
    toolLead: 'Kutsun tööriista, et jätkata.',
    afterTool: 'Tööriist andis tulemuse; teen kokkuvõtte.',
  }),
})

const STOPWORDS = new Set(['the', 'and', 'with', 'that', 'this', 'from', 'please', 'palun', 'ning', 'mida', 'kuidas', 'what', 'about', 'your', 'have'])

/** Pick up to 3 salient words from the last user turn (redacted first, never secrets). */
export function topicWords(messages) {
  const lastUser = Array.isArray(messages) ? [...messages].reverse().find((m) => m?.role === 'user') : null
  const text = typeof lastUser?.content === 'string' ? lastUser.content : ''
  const clean = String(redactDeep(text)).replace(/\[REDACTED[^\]]*\]/g, ' ')
  const ws = (clean.toLowerCase().match(/[a-zõäöüšž]{4,}/g) ?? []).filter((w) => !STOPWORDS.has(w))
  const uniq = [...new Set(ws)]
  uniq.sort((a, b) => b.length - a.length || a.localeCompare(b))
  return uniq.slice(0, 3)
}

/** Canonical digest of everything that determines mock output. */
export function requestDigest({ seed, model, messages, tools, toolChoice, params }) {
  return sha256Hex(
    canonicalize({
      seed: String(seed ?? ''),
      model,
      messages: redactDeep(messages ?? []),
      tools: tools ?? null,
      toolChoice: toolChoice ?? null,
      params: params ?? {},
    }),
  )
}

function sentence(bank, prng) {
  return `${prng.pick(bank.subjects)} ${prng.pick(bank.verbs)} ${prng.pick(bank.objects)} ${prng.pick(bank.tails)}`
}

/** Generate mock prose of roughly `targetTokens` tokens. */
export function generateText({ lang, prng, targetTokens, topics }) {
  const bank = BANK[lang] ?? BANK.en
  const parts = [prng.pick(bank.openers)]
  if (topics.length) parts.push(`${bank.topic}: ${topics.join(', ')}.`)
  let guard = 0
  while (estimateTextTokens(parts.join(' ')) < targetTokens && guard < 400) {
    parts.push(sentence(bank, prng))
    guard += 1
  }
  return parts.join(' ')
}

function applyStop(text, stop) {
  const list = stop === undefined ? [] : Array.isArray(stop) ? stop : [stop]
  let cut = -1
  for (const s of list) {
    const i = text.indexOf(s)
    if (i >= 0 && (cut < 0 || i < cut)) cut = i
  }
  return cut >= 0 ? { text: text.slice(0, cut), stopped: true } : { text, stopped: false }
}

/**
 * Build one choice. Returns { message, finish_reason }.
 */
function buildChoice({ index, seed, digest, lang, messages, tools, toolChoice, maxTokens, stop, responseFormat }) {
  const prng = createPrng(deriveSeed(digest, `choice:${index}`))
  const last = messages[messages.length - 1]
  const bank = BANK[lang] ?? BANK.en
  const tool = chooseTool({ tools, toolChoice, messages })
  if (tool) {
    const call = mockToolCall(tool, { seed: deriveSeed(seed, digest), index })
    return { message: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: 'tool_calls' }
  }
  const topics = topicWords(messages)
  const target = Math.min(maxTokens, prng.int(24, 96))
  let text = generateText({ lang, prng, targetTokens: target, topics })
  if (last?.role === 'tool') text = `${bank.afterTool} ${text}`
  if (responseFormat?.type === 'json_object') {
    text = JSON.stringify({ answer: text, language: lang, digest: digest.slice(0, 16) })
  }
  let finish = 'stop'
  const stopped = applyStop(text, stop)
  text = stopped.text
  if (!stopped.stopped && estimateTextTokens(text) > maxTokens) {
    text = truncateToTokens(text, maxTokens)
    finish = 'length'
  }
  return { message: { role: 'assistant', content: text }, finish_reason: finish }
}

/**
 * Produce an OpenAI-shaped chat.completion. Inputs must already have passed
 * hygiene and budget checks.
 */
export function mockChatCompletion({ seed = '', model, messages, tools, toolChoice, maxTokens = 256, n = 1, stop, responseFormat, temperature, created = MOCK_CREATED_DEFAULT }) {
  const params = { maxTokens, n, stop: stop ?? null, responseFormat: responseFormat ?? null, temperature: temperature ?? null }
  const digest = requestDigest({ seed, model, messages, tools, toolChoice, params })
  const lang = detectConversationLanguage(messages)
  const choices = []
  let completionTokens = 0
  for (let i = 0; i < n; i += 1) {
    const c = buildChoice({ index: i, seed, digest, lang, messages, tools, toolChoice, maxTokens, stop, responseFormat })
    const content = c.message.content ?? ''
    const callText = (c.message.tool_calls ?? []).map((t) => `${t.function.name}${t.function.arguments}`).join('')
    completionTokens += estimateTextTokens(content) + estimateTextTokens(callText)
    choices.push({ index: i, message: c.message, finish_reason: c.finish_reason, logprobs: null })
  }
  const promptTokens = estimatePromptTokens({ messages, tools })
  return {
    id: `chatcmpl-mock-${digest.slice(0, 24)}`,
    object: 'chat.completion',
    created,
    model,
    system_fingerprint: `fp_mock_${digest.slice(24, 34)}`,
    choices,
    usage: { prompt_tokens: promptTokens, completion_tokens: completionTokens, total_tokens: promptTokens + completionTokens },
    language: lang,
    digest,
  }
}
