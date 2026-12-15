/** Golden fixtures for envelope.json. Valid cases were produced by _common ok()/failClosed()/mockComplete(). */
import { DIGEST_A, DIGEST_B } from './constants.mjs'

export const okRead = Object.freeze({
  operational: false,
  status: 'ok',
  action: 'read',
  output: { repo: 'antonioportfelli-boop/FRAME.9', branch: 'Forge.-9' },
  receipt: null,
  reason: 'ok',
  repro: { seed: 'seed-1', apiVersion: 'nx-integration/v1' },
  digest: DIGEST_A,
})

export const deny = Object.freeze({
  operational: false,
  status: 'fail_closed',
  action: 'deny',
  output: null,
  receipt: null,
  reason: 'denied_side_effect',
  repro: { seed: 'seed-1', apiVersion: 'nx-integration/v1' },
  digest: DIGEST_B,
})

export const mock = Object.freeze({
  operational: false,
  status: 'ok',
  action: 'complete',
  output: {
    source: 'mock',
    model: 'gpt-4o-mini',
    text: 'mock:gpt-4o-mini:2684aace4e1d1919d16f28db',
    usage: { prompt: 1, completion: 1, total: 2, maxTokens: 256 },
    digest: '2684aace4e1d1919d16f28dbee309be6b2fd13d07abecc1c82283bd9fc893b2f',
  },
  receipt: null,
  reason: 'mock',
  repro: { seed: 'seed-3', apiVersion: 'nx-integration/v1' },
  digest: '99727434975e919ae696cc5515c99f7030d42562846dde827ebc07ac01c61405',
})

/** requestIds the golden envelopes were produced with (needed to recompute digests). */
export const REQUEST_IDS = Object.freeze({ okRead: 'req-1', deny: 'req-2', mock: 'req-3' })

const w = (base, patch) => ({ ...base, ...patch })

export default Object.freeze({
  schema: 'envelope',
  valid: [
    { name: 'ok read from GitHub client', value: okRead },
    { name: 'denied side effect', value: deny },
    { name: 'deterministic OpenAI mock', value: mock },
    { name: 'transport forbidden on read', value: w(deny, { action: 'read', reason: 'transport_forbidden' }) },
    { name: 'http 403 fail-closed', value: w(deny, { action: 'read', reason: 'http_403' }) },
    { name: 'generic http 500 reject', value: w(deny, { status: 'reject', reason: 'http_500' }) },
    { name: 'reject carries validator output', value: w(deny, { status: 'reject', action: 'read', reason: 'malformed_input', output: { valid: false } }) },
    { name: 'timestamp window reject', value: w(deny, { status: 'reject', reason: 'timestamp_window' }) },
    { name: 'empty seed is allowed', value: w(okRead, { repro: { seed: '', apiVersion: 'nx-integration/v1' } }) },
  ],
  invalid: [
    { name: 'operational flipped to true', value: w(okRead, { operational: true }), codes: ['const_mismatch'] },
    { name: 'unknown status', value: w(okRead, { status: 'maybe' }), codes: ['enum_mismatch'] },
    { name: 'unknown action', value: w(okRead, { action: 'merge' }), codes: ['enum_mismatch'] },
    { name: 'unknown reason', value: w(deny, { reason: 'because' }), codes: ['any_of_none'] },
    { name: 'ok status with deny action', value: w(okRead, { action: 'deny' }), codes: ['not_failed'] },
    { name: 'ok status with failure reason', value: w(okRead, { reason: 'http_404' }), codes: ['enum_mismatch'] },
    { name: 'fail_closed leaks output', value: w(deny, { output: { partial: true } }), codes: ['type_mismatch'] },
    { name: 'denied side effect on read action', value: w(deny, { action: 'read' }), codes: ['const_mismatch'] },
    { name: 'http 403 downgraded to reject', value: w(deny, { status: 'reject', action: 'read', reason: 'http_403' }), codes: ['const_mismatch'] },
    { name: 'wrong api version', value: w(okRead, { repro: { seed: 's', apiVersion: 'kratt-engine/v1' } }), codes: ['const_mismatch'] },
    { name: 'digest not hex', value: w(okRead, { digest: 'XYZ' }), codes: ['format_invalid'] },
    { name: 'digest upper-case hex', value: w(okRead, { digest: DIGEST_A.toUpperCase() }), codes: ['format_invalid'] },
    { name: 'missing digest', value: (({ digest: _digest, ...rest }) => rest)(okRead), codes: ['required_missing'] },
    { name: 'extra top-level key', value: w(okRead, { live: true }), codes: ['additional_property'] },
    { name: 'repro has extra key', value: w(okRead, { repro: { seed: 's', apiVersion: 'nx-integration/v1', extra: 'x' } }), codes: ['additional_property'] },
    { name: 'receipt is a string', value: w(okRead, { receipt: 'nxr_1' }), codes: ['any_of_none'] },
    { name: 'not an object', value: [okRead], codes: ['type_mismatch'] },
  ],
})
