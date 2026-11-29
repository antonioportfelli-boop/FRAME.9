/**
 * Renderable status-board model. Plain data plus two renderers (fixed-width
 * text and Markdown); no UI framework. The board never contains payload
 * bodies, only ids, counts, reasons and redaction-safe descriptions.
 */

export const HEALTH_LEVELS = Object.freeze(['green', 'amber', 'red'])

const DENY_REASONS = new Set(['denied_side_effect', 'policy_denied', 'human_approval_insufficient'])

/**
 * Health rules:
 *  red   - audit chain broken, internal errors, open spans after a run, or a budget dimension exhausted
 *  amber - dead letters that are not policy denials (failures, retries exhausted, 403s)
 *  green - otherwise (policy denials alone are expected and keep the board green)
 */
export function computeHealth({ snapshot, dlq = [] }) {
  const reasons = []
  if (!snapshot?.audit?.chain?.ok) reasons.push('audit_chain_broken')
  if ((snapshot?.budget?.exhausted ?? []).length) reasons.push(...snapshot.budget.exhausted)
  if ((snapshot?.trace?.open ?? 0) > 0) reasons.push('open_spans')
  if (dlq.some((d) => d.reason === 'internal_error' || d.reason === 'step_threw')) reasons.push('internal_error')
  if (reasons.length) return { level: 'red', reasons }
  const failures = dlq.filter((d) => !DENY_REASONS.has(d.reason))
  if (failures.length) return { level: 'amber', reasons: [...new Set(failures.map((d) => d.reason))].sort() }
  return { level: 'green', reasons: [] }
}

export function buildStatusBoard({ snapshot, outcomes = [], dlq = [], recentLimit = 10, title = 'NX orchestrator' } = {}) {
  const limit = Number.isInteger(recentLimit) && recentLimit > 0 ? recentLimit : 10
  const byWorkflow = {}
  for (const o of outcomes) {
    const key = o.workflow ?? '(unrouted)'
    const row = (byWorkflow[key] ??= { workflow: key, completed: 0, denied: 0, failed: 0, compensated: 0, unrouted: 0, total: 0 })
    row.total += 1
    if (o.status in row) row[o.status] += 1
  }
  const health = computeHealth({ snapshot, dlq })
  const recent = outcomes.slice(-limit).map((o) => ({ eventId: o.eventId, type: o.type, lane: o.lane, workflow: o.workflow, status: o.status, reason: o.reason, durationMs: (o.endedMs ?? 0) - (o.startedMs ?? 0) }))
  return Object.freeze({
    title,
    operational: false,
    apiVersion: snapshot?.apiVersion ?? 'nx-integration/v1',
    seed: snapshot?.seed ?? '',
    nowMs: snapshot?.nowMs ?? 0,
    health: Object.freeze(health),
    totals: Object.freeze({ ...(snapshot?.stats ?? {}) }),
    lanes: Object.freeze({ ...(snapshot?.queue ?? {}) }),
    budget: Object.freeze({
      usedUnits: snapshot?.budget?.usedUnits ?? 0,
      limitUnits: snapshot?.budget?.limits?.computeUnits ?? 0,
      admitted: snapshot?.budget?.admitted ?? 0,
      maxEvents: snapshot?.budget?.limits?.maxEvents ?? 0,
      elapsedMs: snapshot?.budget?.elapsedMs ?? 0,
      wallClockMs: snapshot?.budget?.limits?.wallClockMs ?? 0,
      exhausted: snapshot?.budget?.exhausted ?? [],
    }),
    workflows: Object.freeze(Object.values(byWorkflow).sort((a, b) => a.workflow.localeCompare(b.workflow))),
    deadLetters: Object.freeze({ size: dlq.length, byReason: { ...(snapshot?.dlq?.byReason ?? {}) } }),
    policy: Object.freeze({ allow: snapshot?.policy?.allow ?? 0, deny: snapshot?.policy?.deny ?? 0, escalationAttempts: snapshot?.policy?.escalationAttempts ?? [] }),
    audit: Object.freeze({ length: snapshot?.audit?.length ?? 0, chainOk: snapshot?.audit?.chain?.ok === true }),
    recent: Object.freeze(recent),
    digest: snapshot?.digest ?? null,
  })
}

function pad(s, n) {
  const v = String(s ?? '')
  return v.length >= n ? v.slice(0, n) : v + ' '.repeat(n - v.length)
}

export function renderText(board) {
  if (!board || typeof board !== 'object') return 'status board unavailable'
  const lines = []
  lines.push(`${board.title} | health=${board.health.level}${board.health.reasons.length ? ` (${board.health.reasons.join(',')})` : ''} | operational=false`)
  lines.push(`lanes: ${Object.entries(board.lanes).map(([k, v]) => `${k}=${v}`).join(' ')}`)
  lines.push(`budget: units ${board.budget.usedUnits}/${board.budget.limitUnits} events ${board.budget.admitted}/${board.budget.maxEvents} clock ${board.budget.elapsedMs}/${board.budget.wallClockMs}ms`)
  lines.push(`audit: ${board.audit.length} entries chain=${board.audit.chainOk ? 'ok' : 'BROKEN'} | policy allow=${board.policy.allow} deny=${board.policy.deny}`)
  lines.push(`dead letters: ${board.deadLetters.size}${Object.keys(board.deadLetters.byReason).length ? ` ${Object.entries(board.deadLetters.byReason).map(([k, v]) => `${k}=${v}`).join(' ')}` : ''}`)
  lines.push('')
  lines.push(`${pad('workflow', 26)}${pad('done', 6)}${pad('deny', 6)}${pad('fail', 6)}${pad('comp', 6)}total`)
  for (const w of board.workflows) lines.push(`${pad(w.workflow, 26)}${pad(w.completed, 6)}${pad(w.denied, 6)}${pad(w.failed, 6)}${pad(w.compensated, 6)}${w.total}`)
  if (board.recent.length) {
    lines.push('')
    lines.push('recent:')
    for (const r of board.recent) lines.push(`  ${pad(r.status, 12)}${pad(r.workflow ?? '-', 26)}${pad(r.reason, 22)}${r.eventId}`)
  }
  return lines.join('\n')
}

export function renderMarkdown(board) {
  if (!board || typeof board !== 'object') return '_status board unavailable_'
  const out = []
  out.push(`### ${board.title}: ${board.health.level.toUpperCase()}`)
  out.push('')
  out.push(`operational: \`false\` | audit chain: ${board.audit.chainOk ? 'ok' : '**broken**'} | dead letters: ${board.deadLetters.size}`)
  out.push('')
  out.push('| workflow | completed | denied | failed | compensated | total |')
  out.push('|---|---|---|---|---|---|')
  for (const w of board.workflows) out.push(`| ${w.workflow} | ${w.completed} | ${w.denied} | ${w.failed} | ${w.compensated} | ${w.total} |`)
  if (board.recent.length) {
    out.push('')
    out.push('| event | workflow | status | reason |')
    out.push('|---|---|---|---|')
    for (const r of board.recent) out.push(`| \`${r.eventId}\` | ${r.workflow ?? '-'} | ${r.status} | ${r.reason} |`)
  }
  return out.join('\n')
}
