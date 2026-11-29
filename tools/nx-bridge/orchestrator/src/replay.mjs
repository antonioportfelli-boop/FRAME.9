/**
 * Record / replay.
 *
 * A recorder wraps an orchestrator and keeps the exact ingest inputs in order
 * (receipts, signed webhooks, notBefore times). `replay` feeds the same inputs
 * into a fresh orchestrator built from the same options and reports whether
 * the run digest, outcome list and audit chain match. Determinism is a
 * contract: equal seed + equal inputs => equal digest.
 */
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { createOrchestrator } from './orchestrator.mjs'

export function createRecorder(orchestrator) {
  const log = []
  return Object.freeze({
    ingestReceipt(receipt, opts = {}) {
      log.push(Object.freeze({ kind: 'receipt', receipt, opts: { ...opts } }))
      return orchestrator.ingestReceipt(receipt, opts)
    },
    ingestWebhook(rawBody, headers = {}, opts = {}) {
      log.push(Object.freeze({ kind: 'webhook', rawBody, headers: { ...headers }, opts: { ...opts } }))
      return orchestrator.ingestWebhook(rawBody, headers, opts)
    },
    run: (args) => orchestrator.run(args),
    log: () => log.slice(),
    orchestrator,
  })
}

export function logDigest(log) {
  return sha256Hex(
    canonicalize(
      (log ?? []).map((e) => (e.kind === 'webhook' ? { kind: e.kind, body: sha256Hex(String(e.rawBody)), opts: e.opts } : { kind: e.kind, id: e.receipt?.id ?? null, opts: e.opts })),
    ),
  )
}

/** Feed a recorded log into `orchestrator` (without running it). */
export function feed(orchestrator, log) {
  const results = []
  for (const e of log ?? []) {
    if (e.kind === 'webhook') results.push(orchestrator.ingestWebhook(e.rawBody, e.headers, e.opts))
    else if (e.kind === 'receipt') results.push(orchestrator.ingestReceipt(e.receipt, e.opts))
  }
  return results
}

function summarize(orch) {
  return {
    digest: orch.digest(),
    outcomes: orch.outcomes().map((x) => ({ eventId: x.eventId, workflow: x.workflow, status: x.status, reason: x.reason, sagaDigest: x.sagaDigest })),
    auditHead: orch.auditEntries().at(-1)?.digest ?? null,
    auditOk: orch.verifyAudit().ok,
  }
}

/**
 * @param {object[]} log recorder log
 * @param {object} options createOrchestrator options (transports must be fresh scripted transports for a faithful replay)
 */
export async function replay(log, options = {}) {
  try {
    const orch = createOrchestrator(options)
    const ingest = feed(orch, log)
    await orch.run()
    return { ok: true, orchestrator: orch, ingest, ...summarize(orch) }
  } catch {
    return { ok: false, orchestrator: null, ingest: [], digest: null, outcomes: [], auditHead: null, auditOk: false }
  }
}

/** Compare two summaries; returns the first diverging outcome index or -1. */
export function compareRuns(a, b) {
  if (!a || !b) return { equal: false, firstDivergence: 0 }
  const n = Math.max(a.outcomes?.length ?? 0, b.outcomes?.length ?? 0)
  for (let i = 0; i < n; i += 1) {
    if (canonicalize(a.outcomes?.[i] ?? null) !== canonicalize(b.outcomes?.[i] ?? null)) return { equal: false, firstDivergence: i }
  }
  if (a.digest !== b.digest || a.auditHead !== b.auditHead) return { equal: false, firstDivergence: n }
  return { equal: true, firstDivergence: -1 }
}

export function summarizeRun(orch) {
  return summarize(orch)
}
