/**
 * Mock model catalog helpers and the ChatGPT (OpenAI adapter) bridge.
 *
 * The adapter is the copied nx-integration/v1 kernel in `_common/`. This lane
 * only ever calls it in mock mode: `askCatalog()` refuses `mode: 'live'` and
 * refuses any adapter result whose source is not `mock`.
 */
import { failClosed, ok, rejected, redactValue } from '../_common/integration-api.mjs'
import { asArray, compareScalars, isPlainObject, stableSort } from './util.mjs'
import { findModel, findRepo, bindingsForRepo } from './catalog-state.mjs'
import { MODEL_CAPABILITIES, MODEL_TIERS } from './records.mjs'

const TIER_RANK = Object.freeze({ small: 0, general: 1, reasoning: 2, flagship: 3 })

/** Deterministic token estimate: ceil(chars / 4) per message plus 4 overhead each. */
export function estimateTokens(messages) {
  let total = 0
  for (const m of asArray(messages)) total += 4 + Math.ceil(String(m?.content ?? '').length / 4)
  return total
}

export function resolveModel(state, ref) {
  return findModel(state, ref)
}

/**
 * Picks a model deterministically. Options:
 *   capability (string or array, all required), tier (exact), minTier,
 *   prefer: 'smallest' (default) | 'largest'
 * Ties break on modelId ascending. Returns the record or null.
 */
export function pickModel(state, { capability, tier, minTier, prefer = 'smallest' } = {}) {
  const caps = Array.isArray(capability) ? capability : capability ? [capability] : []
  if (caps.some((c) => !MODEL_CAPABILITIES.includes(c))) return null
  if (tier !== undefined && !MODEL_TIERS.includes(tier)) return null
  if (minTier !== undefined && !MODEL_TIERS.includes(minTier)) return null
  const candidates = asArray(state?.models).filter(
    (m) =>
      caps.every((c) => m.capabilities.includes(c)) &&
      (tier === undefined || m.tier === tier) &&
      (minTier === undefined || TIER_RANK[m.tier] >= TIER_RANK[minTier]),
  )
  const sign = prefer === 'largest' ? -1 : 1
  const sorted = stableSort(
    candidates,
    (a, b) => sign * (TIER_RANK[a.tier] - TIER_RANK[b.tier]) || compareScalars(a.modelId, b.modelId, { caseInsensitive: false }),
  )
  return sorted[0] ?? null
}

/** The mock model bound to a repo via a repo_model binding, else null. */
export function modelForRepo(state, ref) {
  const b = bindingsForRepo(state, ref).find((x) => x.type === 'repo_model')
  return b ? findModel(state, b.modelId) : null
}

/** Compact, secret-free context lines describing a repo and its bindings. */
export function repoContextLines(state, ref) {
  const repo = findRepo(state, ref)
  if (!repo) return []
  const lines = [
    `repo ${repo.fullName} default=${repo.defaultBranch} wave=${repo.wave} policy=${repo.targetPolicy}`,
  ]
  if (repo.workTarget) lines.push(`work target ${repo.workTarget.branch} @ ${repo.workTarget.sha}`)
  for (const b of bindingsForRepo(state, repo.fullName)) {
    lines.push(`binding ${b.slug} type=${b.type} target=${b.siteId ?? b.modelId ?? 'none'} mode=${b.deployMode}`)
  }
  return lines
}

/**
 * Builds chat messages for a catalog question. Context is redacted and never
 * includes tokens; the question itself is passed through redactValue too.
 */
export function buildCatalogPrompt(state, { question, repo } = {}) {
  if (typeof question !== 'string' || !question.trim()) return null
  const context = repo ? repoContextLines(state, repo) : []
  const system = [
    'You answer questions about the nx-bridge catalog. operational=false.',
    'Never suggest deploys, merges, pushes to main, or targeting KRATT-PRIME.',
    ...context,
  ].join('\n')
  return [
    { role: 'system', content: redactValue(system) },
    { role: 'user', content: redactValue(question.trim()) },
  ]
}

/**
 * Asks the injected OpenAI adapter (mock mode) a catalog question.
 * Returns an nx envelope. Reasons: mock, malformed_input, not_found,
 * denied_side_effect (mode live), secret_in_prompt, over_budget,
 * transport_forbidden (no adapter), and any adapter reason passed through.
 */
export async function askCatalog(state, adapter, request = {}) {
  const requestId = typeof request?.requestId === 'string' ? request.requestId : ''
  const seed = typeof request?.seed === 'string' ? request.seed : ''
  const extra = { requestId, seed }
  if (!isPlainObject(request)) return failClosed('malformed_input', extra)
  if (request.mode !== undefined && request.mode !== 'mock') return failClosed('denied_side_effect', { ...extra, action: 'deny' })
  if (!adapter || typeof adapter.complete !== 'function') return failClosed('transport_forbidden', { ...extra, action: 'complete' })
  const model = request.model ? findModel(state, request.model) : (request.repo && modelForRepo(state, request.repo)) || pickModel(state, { capability: 'chat' })
  if (!model) return rejected('not_found', { ...extra, action: 'complete' })
  if (request.repo && !findRepo(state, request.repo)) return rejected('unknown_repo', { ...extra, action: 'complete' })
  const messages = buildCatalogPrompt(state, request)
  if (!messages) return failClosed('malformed_input', extra)
  const promptTokens = estimateTokens(messages)
  const maxTokens = Number.isInteger(request.maxTokens) && request.maxTokens > 0 ? Math.min(request.maxTokens, model.mockMaxTokens) : model.mockMaxTokens
  if (promptTokens > maxTokens) return rejected('over_budget', { ...extra, action: 'complete', output: { promptTokens, maxTokens } })
  let res
  try {
    res = await adapter.complete({ requestId, model: model.modelId, messages, seed, budget: { maxTokens }, mode: 'mock' })
  } catch {
    return failClosed('transport_error', { ...extra, action: 'complete' })
  }
  if (!res || res.status !== 'ok') return failClosed(typeof res?.reason === 'string' ? res.reason : 'transport_error', { ...extra, action: 'complete' })
  if (res.output?.source !== 'mock') return failClosed('denied_side_effect', { ...extra, action: 'deny' })
  return ok(
    'complete',
    {
      source: 'mock',
      model: model.modelId,
      text: res.output.text,
      promptTokens,
      maxTokens,
      adapterDigest: res.digest,
    },
    { ...extra, reason: 'mock' },
  )
}
