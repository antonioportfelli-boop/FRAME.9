/**
 * Lightweight language detection for the mock: Estonian vs English.
 * Code identifiers stay English; only generated mock prose follows the
 * detected language so bilingual fixtures produce bilingual replies.
 */

const ET_CHARS_RE = /[õäöüšžÕÄÖÜŠŽ]/g
const ET_WORDS = new Set([
  'ja', 'on', 'ei', 'see', 'et', 'kas', 'mis', 'kuidas', 'palun', 'tere', 'aitäh', 'minu', 'sinu', 'meie',
  'ning', 'ka', 'kui', 'aga', 'või', 'mul', 'sul', 'oli', 'olen', 'oled', 'täna', 'homme', 'eile', 'kõik',
  'üks', 'kaks', 'kolm', 'hea', 'halb', 'suur', 'väike', 'koosolek', 'projekt', 'ülesanne', 'kokkuvõte',
  'selgita', 'kirjuta', 'tee', 'anna', 'näita', 'miks', 'millal', 'kus', 'kes', 'jah', 'nüüd',
])
const EN_WORDS = new Set([
  'the', 'and', 'is', 'are', 'of', 'to', 'in', 'what', 'how', 'please', 'hello', 'thanks', 'my', 'your',
  'our', 'with', 'for', 'but', 'or', 'was', 'were', 'today', 'tomorrow', 'yesterday', 'all', 'one', 'two',
  'good', 'bad', 'big', 'small', 'meeting', 'project', 'task', 'summary', 'explain', 'write', 'make',
  'give', 'show', 'why', 'when', 'where', 'who', 'yes', 'now', 'this', 'that', 'can', 'you',
])

export const LANGUAGES = Object.freeze(['en', 'et'])

export function detectLanguage(text) {
  if (typeof text !== 'string' || !text.trim()) return { lang: 'en', confidence: 0, scores: { en: 0, et: 0 } }
  const lower = text.toLowerCase()
  const words = lower.match(/[a-zõäöüšž]+/g) ?? []
  let et = 0
  let en = 0
  for (const w of words) {
    if (ET_WORDS.has(w)) et += 2
    if (EN_WORDS.has(w)) en += 2
  }
  et += (lower.match(ET_CHARS_RE) ?? []).length
  const total = et + en
  if (total === 0) return { lang: 'en', confidence: 0, scores: { en, et } }
  const lang = et > en ? 'et' : 'en'
  const confidence = Math.round((Math.max(et, en) / total) * 1000) / 1000
  return { lang, confidence, scores: { en, et } }
}

/** Detect language over the user turns of a conversation (latest weighted double). */
export function detectConversationLanguage(messages) {
  if (!Array.isArray(messages)) return 'en'
  const users = messages.filter((m) => m && m.role === 'user' && typeof m.content === 'string')
  if (users.length === 0) return 'en'
  let et = 0
  let en = 0
  users.forEach((m, i) => {
    const weight = i === users.length - 1 ? 2 : 1
    const r = detectLanguage(m.content)
    et += r.scores.et * weight
    en += r.scores.en * weight
  })
  return et > en ? 'et' : 'en'
}
