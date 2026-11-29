/** Golden fixtures for orchestrator-event.json. */
import { DIGEST_A } from './constants.mjs'

const base = { eventId: 'nxe_0123456789abcdef', runId: 'run-2026-11-29-a', seq: 1, ts: '2026-11-29T04:30:00Z', operational: false, seed: 'seed-1' }
const step = { name: 'read-repo', client: 'github', operation: 'getRepo' }
const ev = (patch) => ({ ...base, ...patch })

export const stream = Object.freeze([
  ev({ kind: 'plan', steps: [step, { name: 'preview-meta', client: 'netlify', operation: 'getDeploy' }, { name: 'summarise', client: 'openai', operation: 'complete' }] }),
  ev({ seq: 2, kind: 'step_start', step }),
  ev({ seq: 3, kind: 'step_result', step, envelopeDigest: DIGEST_A, status: 'ok', reason: 'ok' }),
  ev({ seq: 4, kind: 'deny', step: { name: 'merge', client: 'github', operation: 'mergePull', sideEffect: true }, status: 'fail_closed', reason: 'denied_side_effect' }),
  ev({ seq: 5, kind: 'complete', summary: { ok: 1, reject: 0, fail_closed: 1, denied: 1 } }),
])

export default Object.freeze({
  schema: 'orchestrator-event',
  valid: [
    ...stream.map((value, i) => ({ name: `stream event ${i + 1} (${value.kind})`, value })),
    { name: 'error event', value: ev({ seq: 6, kind: 'error', reason: 'transport_forbidden', message: 'no transport injected for netlify' }) },
    { name: 'uuid event id', value: ev({ eventId: '4f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f', kind: 'step_start', step }) },
  ],
  invalid: [
    { name: 'operational true', value: ev({ kind: 'step_start', step, operational: true }), codes: ['const_mismatch'] },
    { name: 'plan without steps', value: ev({ kind: 'plan' }), codes: ['required_missing'] },
    { name: 'plan with empty steps', value: ev({ kind: 'plan', steps: [] }), codes: ['array_too_short'] },
    { name: 'step_result without digest', value: ev({ kind: 'step_result', step, status: 'ok', reason: 'ok' }), codes: ['required_missing'] },
    { name: 'deny that claims ok', value: ev({ kind: 'deny', step, status: 'ok', reason: 'ok' }), codes: ['const_mismatch'] },
    { name: 'error with ok reason', value: ev({ kind: 'error', reason: 'ok', message: 'x' }), codes: ['not_failed'] },
    { name: 'error message carries token', value: ev({ kind: 'error', reason: 'transport_error', message: 'ghp_' + 'FAKEFAKEFAKE1234' }), codes: ['not_failed'] },
    { name: 'unknown client', value: ev({ kind: 'step_start', step: { ...step, client: 'slack' } }), codes: ['enum_mismatch'] },
    { name: 'step_start with status', value: ev({ kind: 'step_start', step, status: 'ok' }), codes: ['false_schema'] },
    { name: 'complete without summary', value: ev({ kind: 'complete' }), codes: ['required_missing'] },
    { name: 'bad event id', value: ev({ eventId: 'evt-1', kind: 'step_start', step }), codes: ['any_of_none'] },
    { name: 'unknown kind', value: ev({ kind: 'deploy' }), codes: ['enum_mismatch'] },
  ],
})

export const orchestratorAnchors = Object.freeze([
  { schema: 'orchestrator-event#stream', value: stream, valid: true },
  { schema: 'orchestrator-event#stream', value: stream.slice(1), valid: false, codes: ['const_mismatch'] },
])
