/**
 * Model catalog. Names and published context sizes only; the presence of a
 * model here does not mean it was called. Prices are internal mock units
 * (per 1k tokens) used by the usage ledger, not OpenAI list prices.
 */

const CHAT = Object.freeze(['chat', 'tools', 'streaming', 'json_mode', 'seed'])

const CATALOG = [
  {
    id: 'gpt-4.1',
    kind: 'chat',
    family: 'gpt-4.1',
    contextWindow: 1047576,
    maxOutputTokens: 32768,
    capabilities: CHAT,
    mockUnits: { promptPer1k: 20, completionPer1k: 80 },
  },
  {
    id: 'gpt-4o',
    kind: 'chat',
    family: 'gpt-4o',
    contextWindow: 128000,
    maxOutputTokens: 16384,
    capabilities: CHAT,
    mockUnits: { promptPer1k: 25, completionPer1k: 100 },
  },
  {
    id: 'gpt-4o-mini',
    kind: 'chat',
    family: 'gpt-4o',
    contextWindow: 128000,
    maxOutputTokens: 16384,
    capabilities: CHAT,
    mockUnits: { promptPer1k: 2, completionPer1k: 6 },
  },
  {
    id: 'o4-mini',
    kind: 'chat',
    family: 'o-series',
    contextWindow: 200000,
    maxOutputTokens: 100000,
    capabilities: Object.freeze(['chat', 'tools', 'streaming', 'reasoning', 'seed']),
    mockUnits: { promptPer1k: 11, completionPer1k: 44 },
  },
  {
    id: 'text-embedding-3-small',
    kind: 'embedding',
    family: 'text-embedding-3',
    contextWindow: 8191,
    maxOutputTokens: 0,
    dimensions: 1536,
    capabilities: Object.freeze(['embeddings', 'dimensions']),
    mockUnits: { promptPer1k: 1, completionPer1k: 0 },
  },
  {
    id: 'text-embedding-3-large',
    kind: 'embedding',
    family: 'text-embedding-3',
    contextWindow: 8191,
    maxOutputTokens: 0,
    dimensions: 3072,
    capabilities: Object.freeze(['embeddings', 'dimensions']),
    mockUnits: { promptPer1k: 3, completionPer1k: 0 },
  },
]

function freezeModel(m) {
  return Object.freeze({ ...m, mockUnits: Object.freeze({ ...m.mockUnits }), capabilities: Object.freeze([...m.capabilities]) })
}

export const MODEL_CATALOG = Object.freeze(CATALOG.map(freezeModel))
export const CHAT_MODEL_IDS = Object.freeze(MODEL_CATALOG.filter((m) => m.kind === 'chat').map((m) => m.id))
export const EMBEDDING_MODEL_IDS = Object.freeze(MODEL_CATALOG.filter((m) => m.kind === 'embedding').map((m) => m.id))
export const DEFAULT_CHAT_MODEL = 'gpt-4o-mini'
export const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small'

const BY_ID = new Map(MODEL_CATALOG.map((m) => [m.id, m]))

/** Date-suffixed aliases resolve to their base id, e.g. gpt-4o-2024-08-06 -> gpt-4o. */
const DATED_RE = /^(.+?)-(\d{4}-\d{2}-\d{2})$/

export function getModel(id) {
  if (typeof id !== 'string' || !id) return null
  if (BY_ID.has(id)) return BY_ID.get(id)
  const m = DATED_RE.exec(id)
  if (m && BY_ID.has(m[1])) return BY_ID.get(m[1])
  return null
}

export function hasCapability(id, capability) {
  const model = getModel(id)
  return Boolean(model && model.capabilities.includes(capability))
}

/**
 * Resolve a requested model id.
 * strict=true rejects unknown ids; strict=false falls back to the default for the kind.
 */
export function resolveModel(id, { kind = 'chat', strict = false } = {}) {
  const model = getModel(id)
  if (model && model.kind === kind) return { ok: true, model, requested: id ?? null, fallback: false }
  if (strict) return { ok: false, model: null, requested: id ?? null, fallback: false }
  const fallbackId = kind === 'embedding' ? DEFAULT_EMBEDDING_MODEL : DEFAULT_CHAT_MODEL
  return { ok: true, model: BY_ID.get(fallbackId), requested: id ?? null, fallback: true }
}

/** OpenAI-shaped list payload for GET /v1/models, built from the catalog. */
export function listModelsPayload({ kind } = {}) {
  const data = MODEL_CATALOG.filter((m) => !kind || m.kind === kind).map((m) => ({
    id: m.id,
    object: 'model',
    owned_by: 'catalog',
    kind: m.kind,
    context_window: m.contextWindow,
    max_output_tokens: m.maxOutputTokens,
    capabilities: [...m.capabilities],
  }))
  return { object: 'list', data }
}

/** Mock cost units for a usage record. Integers only (milli-units) to stay deterministic. */
export function mockCostUnits(id, { promptTokens = 0, completionTokens = 0 } = {}) {
  const model = getModel(id)
  if (!model) return 0
  const p = Math.max(0, Math.floor(Number(promptTokens) || 0))
  const c = Math.max(0, Math.floor(Number(completionTokens) || 0))
  return Math.round((p * model.mockUnits.promptPer1k + c * model.mockUnits.completionPer1k) / 1000 * 1000) / 1000
}
