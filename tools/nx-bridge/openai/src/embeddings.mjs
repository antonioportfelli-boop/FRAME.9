/**
 * Deterministic embeddings mock and vector utilities.
 *
 * Each input string is mapped to a unit vector by feature hashing of word
 * unigrams and character trigrams (signed, sha256-derived buckets). Similar
 * texts therefore get similar vectors, which makes the mock useful for
 * retrieval tests, and the same text always produces the same vector.
 */
import { createHash } from 'node:crypto'
import { estimateTextTokens } from './tokenizer.mjs'

export const MAX_EMBEDDING_INPUTS = 2048
export const MIN_DIMENSIONS = 8

function bucket(feature, dims, salt) {
  const h = createHash('sha256').update(`${salt}\u0000${feature}`, 'utf8').digest()
  const idx = h.readUInt32LE(0) % dims
  const sign = h[4] & 1 ? 1 : -1
  return { idx, sign }
}

export function features(text) {
  const lower = String(text ?? '').toLowerCase().normalize('NFC')
  const words = lower.match(/[\p{L}\p{N}]+/gu) ?? []
  const out = []
  for (const w of words) {
    out.push(`w:${w}`)
    const padded = `^${w}$`
    for (let i = 0; i + 3 <= padded.length; i += 1) out.push(`c:${padded.slice(i, i + 3)}`)
  }
  return out
}

export function l2norm(vec) {
  let s = 0
  for (const v of vec) s += v * v
  return Math.sqrt(s)
}

export function normalize(vec) {
  const n = l2norm(vec)
  if (n === 0) return vec.map(() => 0)
  return vec.map((v) => v / n)
}

/** Round to 6 decimals so JSON output is byte-stable across platforms. */
function round6(v) {
  return Math.round(v * 1e6) / 1e6
}

export function embedText(text, { dimensions = 1536, salt = '' } = {}) {
  const dims = Math.max(MIN_DIMENSIONS, Math.floor(Number(dimensions) || 0))
  const vec = new Array(dims).fill(0)
  const feats = features(text)
  for (const f of feats) {
    const { idx, sign } = bucket(f, dims, salt)
    vec[idx] += sign * (f.startsWith('w:') ? 2 : 1)
  }
  if (feats.length === 0) {
    // Empty or symbol-only text still gets a stable, non-zero vector.
    const { idx } = bucket(`empty:${text}`, dims, salt)
    vec[idx] = 1
  }
  return normalize(vec).map(round6)
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || a.length === 0) return 0
  let dot = 0
  let na = 0
  let nb = 0
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i]
    na += a[i] * a[i]
    nb += b[i] * b[i]
  }
  if (na === 0 || nb === 0) return 0
  return dot / (Math.sqrt(na) * Math.sqrt(nb))
}

/** OpenAI-shaped embeddings list payload. */
export function mockEmbeddings({ model, input, dimensions, seed = '' }) {
  const inputs = Array.isArray(input) ? input : [input]
  const data = inputs.map((text, index) => ({ object: 'embedding', index, embedding: embedText(text, { dimensions, salt: seed }) }))
  const tokens = inputs.reduce((a, t) => a + estimateTextTokens(String(t)), 0)
  return { object: 'list', model, data, usage: { prompt_tokens: tokens, total_tokens: tokens } }
}

/** Rank documents by cosine similarity to a query vector. Stable on ties. */
export function rankBySimilarity(queryVec, docs) {
  return (Array.isArray(docs) ? docs : [])
    .map((d, i) => ({ id: d.id ?? i, index: i, score: round6(cosineSimilarity(queryVec, d.embedding)) }))
    .sort((x, y) => y.score - x.score || x.index - y.index)
}
