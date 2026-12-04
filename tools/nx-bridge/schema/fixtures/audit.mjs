/** Golden fixtures for audit-entry.json. The two-entry chain was produced by _common createAuditLog(). */
import { ZERO_DIGEST } from './constants.mjs'

export const chain = Object.freeze([
  Object.freeze({
    seq: 1,
    ts: '2026-11-29T04:00:00.000Z',
    actor: 'nx',
    kind: 'client_call',
    requestId: 'req-5',
    payloadRedacted: { path: '/repos/antonioportfelli-boop/FRAME.9' },
    prevDigest: ZERO_DIGEST,
    digest: 'c7aaf8e39a5b09fb55fe538194411b80c78b61a53fb34a582db0b2ea15f8c8bc',
  }),
  Object.freeze({
    seq: 2,
    ts: '2026-11-29T04:00:01.000Z',
    actor: 'nx',
    kind: 'deny',
    requestId: 'req-6',
    payloadRedacted: { op: 'mergePull' },
    prevDigest: 'c7aaf8e39a5b09fb55fe538194411b80c78b61a53fb34a582db0b2ea15f8c8bc',
    digest: '6bd0ce090cc2b0422869bff1fb345bb09eeca4224c7c8b3a0de00682732d9ca8',
  }),
])

const [first, second] = chain
const e = (patch) => ({ ...second, ...patch })

export default Object.freeze({
  schema: 'audit-entry',
  valid: [
    { name: 'genesis entry', value: first },
    { name: 'linked entry', value: second },
    { name: 'redacted credential key', value: e({ kind: 'webhook', payloadRedacted: { authorization: '[REDACTED]', status: 200 } }) },
    { name: 'actor with scope', value: e({ actor: 'lane:L03/schema', kind: 'mock' }) },
    { name: 'error kind with empty payload', value: e({ kind: 'error', payloadRedacted: {} }) },
  ],
  invalid: [
    { name: 'seq zero', value: e({ seq: 0 }), codes: ['number_too_small'] },
    { name: 'genesis with non-zero prevDigest', value: { ...first, prevDigest: second.digest }, codes: ['const_mismatch'] },
    { name: 'later entry with zero prevDigest', value: e({ prevDigest: ZERO_DIGEST }), codes: ['not_failed'] },
    { name: 'unknown kind', value: e({ kind: 'merge' }), codes: ['enum_mismatch'] },
    { name: 'empty actor', value: e({ actor: '' }), codes: ['string_too_short'] },
    { name: 'actor with spaces', value: e({ actor: 'Theodor K' }), codes: ['pattern_mismatch'] },
    { name: 'raw credential in payload', value: e({ payloadRedacted: { password: 'hunter2' } }), codes: ['const_mismatch'] },
    { name: 'bearer value in payload', value: e({ payloadRedacted: { header: 'Bearer ' + 'abc.def.ghi' } }), codes: ['any_of_none'] },
    { name: 'digest wrong length', value: e({ digest: 'abc' }), codes: ['format_invalid'] },
    { name: 'missing ts', value: (({ ts: _ts, ...rest }) => rest)(second), codes: ['required_missing'] },
    { name: 'extra key', value: e({ sig: 'x' }), codes: ['additional_property'] },
  ],
})
