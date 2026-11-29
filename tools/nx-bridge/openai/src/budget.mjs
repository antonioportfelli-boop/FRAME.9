/**
 * Token budget estimator and enforcer.
 *
 * A budget is `{ maxPromptTokens?, maxTokens?, maxTotalTokens? }`. The model
 * context window is always enforced in addition to any explicit budget.
 * Functions return plain results and never throw.
 */
import { getModel } from './models.mjs'
import { REASONS } from './reason-codes.mjs'
import { estimateMessageTokens, estimatePromptTokens, estimateToolsTokens, REPLY_PRIMER_TOKENS } from './tokenizer.mjs'

export const DEFAULT_MAX_COMPLETION_TOKENS = 256

function toLimit(v) {
  if (v === undefined || v === null) return null
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0) return NaN
  return Math.floor(n)
}

/** Normalise a budget object. Returns { ok, budget } or { ok:false, reason, field }. */
export function normalizeBudget(budget) {
  if (budget === undefined || budget === null) {
    return { ok: true, budget: { maxPromptTokens: null, maxTokens: DEFAULT_MAX_COMPLETION_TOKENS, maxTotalTokens: null } }
  }
  if (typeof budget !== 'object' || Array.isArray(budget)) return { ok: false, reason: REASONS.INVALID_PARAMETER, field: 'budget' }
  const out = {
    maxPromptTokens: toLimit(budget.maxPromptTokens),
    maxTokens: toLimit(budget.maxTokens ?? DEFAULT_MAX_COMPLETION_TOKENS),
    maxTotalTokens: toLimit(budget.maxTotalTokens),
  }
  for (const [k, v] of Object.entries(out)) {
    if (Number.isNaN(v)) return { ok: false, reason: REASONS.INVALID_PARAMETER, field: `budget.${k}` }
  }
  if (out.maxTokens === 0) return { ok: false, reason: REASONS.INVALID_PARAMETER, field: 'budget.maxTokens' }
  return { ok: true, budget: out }
}

/**
 * Check a request against its budget and model context window.
 * Returns { ok, reason, estimate } where estimate has prompt, completion, total, contextWindow, headroom.
 */
export function checkBudget({ model, messages, tools, budget } = {}) {
  const nb = normalizeBudget(budget)
  if (!nb.ok) return { ok: false, reason: nb.reason, field: nb.field, estimate: null }
  const b = nb.budget
  const m = getModel(model)
  const prompt = estimatePromptTokens({ messages, tools })
  const completion = b.maxTokens
  const total = prompt + completion
  const contextWindow = m ? m.contextWindow : null
  const maxOutput = m ? m.maxOutputTokens : null
  const estimate = {
    prompt,
    completion,
    total,
    contextWindow,
    headroom: contextWindow === null ? null : contextWindow - total,
  }
  if (b.maxPromptTokens !== null && prompt > b.maxPromptTokens) return { ok: false, reason: REASONS.OVER_BUDGET, field: 'budget.maxPromptTokens', estimate }
  if (b.maxTotalTokens !== null && total > b.maxTotalTokens) return { ok: false, reason: REASONS.OVER_BUDGET, field: 'budget.maxTotalTokens', estimate }
  if (maxOutput !== null && maxOutput > 0 && completion > maxOutput) return { ok: false, reason: REASONS.INVALID_PARAMETER, field: 'budget.maxTokens', estimate }
  if (contextWindow !== null && total > contextWindow) return { ok: false, reason: REASONS.CONTEXT_OVERFLOW, field: 'model.contextWindow', estimate }
  return { ok: true, reason: REASONS.OK, field: null, estimate }
}

/**
 * Fit a conversation into a prompt token limit by dropping the oldest
 * non-system turns first. System/developer messages are always kept. A tool
 * message is dropped together with the assistant message that called it so
 * the history stays valid.
 */
export function fitMessages(messages, maxPromptTokens, { tools } = {}) {
  if (!Array.isArray(messages)) return { messages: [], dropped: 0, tokens: 0 }
  const limit = Math.max(0, Math.floor(Number(maxPromptTokens) || 0))
  const pinned = []
  const rest = []
  messages.forEach((m, i) => {
    if (m && (m.role === 'system' || m.role === 'developer')) pinned.push(i)
    else rest.push(i)
  })
  const fixed = REPLY_PRIMER_TOKENS + estimateToolsTokens(tools) + pinned.reduce((a, i) => a + estimateMessageTokens(messages[i]), 0)
  const groups = []
  for (const i of rest) {
    const msg = messages[i]
    if (msg && msg.role === 'tool' && groups.length > 0) groups[groups.length - 1].push(i)
    else groups.push([i])
  }
  let used = fixed
  const keep = new Set(pinned)
  for (let g = groups.length - 1; g >= 0; g -= 1) {
    const cost = groups[g].reduce((a, i) => a + estimateMessageTokens(messages[i]), 0)
    if (used + cost > limit) break
    used += cost
    for (const i of groups[g]) keep.add(i)
  }
  const kept = messages.filter((_, i) => keep.has(i))
  return { messages: kept, dropped: messages.length - kept.length, tokens: used }
}
