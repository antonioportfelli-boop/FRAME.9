/** Golden fixtures for receipt.json. The netlify receipt was produced by _common buildReceipt() with FIXTURE_SECRET. */
import { DEPLOY, SITE } from './constants.mjs'

export const signedNetlify = Object.freeze({
  id: 'nxr_0123456789abcdef0123456789abcdef',
  ts: '2026-11-29T04:15:00.000Z',
  source: 'netlify',
  type: 'netlify.deploy_preview',
  action: 'preview_meta',
  status: 'ok',
  repo: null,
  ref: null,
  siteId: SITE.krattFabric,
  deployId: DEPLOY.krattFabric,
  previewUrl: 'https://deploy-preview-12--kratt-fabric.netlify.app',
  requestId: 'req-4',
  seed: 'seed-4',
  payloadRedacted: { state: 'ready' },
  nonce: 'nxn_fedcba9876543210fedcba9876543210',
  signature: { alg: 'hmac-sha256', hex: '9b2ecf99d5ef3a949fe9ecab8f86f408b84c63f8eff6fbe63c4493d3e000121b' },
})

export const github = Object.freeze({
  id: '4f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
  ts: '2026-11-29T06:20:00+02:00',
  source: 'github',
  type: 'github.pull_request',
  action: 'read',
  status: 'ok',
  repo: 'antonioportfelli-boop/FRAME.9',
  ref: 'refs/heads/Forge.-9',
  siteId: null,
  deployId: null,
  previewUrl: null,
  requestId: 'req-pr-49',
  seed: '',
  payloadRedacted: { number: 49, authorization: '[REDACTED]', labels: ['kratt', 'schema'] },
  nonce: 'nxn_00112233445566778899aabbccddeeff',
  signature: { alg: 'hmac-sha256', hex: '' },
})

const denyReceipt = {
  ...github,
  source: 'nx',
  type: 'nx.deny',
  action: 'deny',
  status: 'fail_closed',
  repo: null,
  ref: null,
  payloadRedacted: { op: 'mergePull' },
}

const w = (patch) => ({ ...github, ...patch })

export default Object.freeze({
  schema: 'receipt',
  valid: [
    { name: 'signed netlify deploy preview', value: signedNetlify },
    { name: 'unsigned github pull_request', value: github },
    { name: 'nx deny receipt', value: denyReceipt },
    {
      name: 'openai completion without optional ids',
      value: (({ repo: _repo, ref: _ref, siteId: _siteId, deployId: _deployId, previewUrl: _previewUrl, ...r }) => ({ ...r, source: 'openai', type: 'openai.completion', action: 'complete' }))(github),
    },
    {
      name: 'heartbeat with nested redacted payload',
      value: { ...denyReceipt, type: 'nx.heartbeat', action: 'read', status: 'ok', payloadRedacted: { nested: { api_key: '[REDACTED]', n: [1, 2, null] } } },
    },
  ],
  invalid: [
    { name: 'source does not match type', value: w({ source: 'openai' }), codes: ['one_of_none'] },
    { name: 'unknown receipt type', value: w({ type: 'github.release' }), codes: ['enum_mismatch'] },
    { name: 'id with wrong prefix', value: w({ id: 'rcpt_123' }), codes: ['format_invalid'] },
    { name: 'empty id', value: w({ id: '' }), codes: ['string_too_short'] },
    { name: 'ts not ISO-8601', value: w({ ts: '29/11/2026 06:20' }), codes: ['format_invalid'] },
    { name: 'ts impossible date', value: w({ ts: '2026-02-30T00:00:00Z' }), codes: ['format_invalid'] },
    { name: 'repo slug traversal', value: w({ repo: 'antonioportfelli-boop/../etc' }), codes: ['any_of_none'] },
    { name: 'ref not fully qualified', value: w({ ref: 'Forge.-9' }), codes: ['any_of_none'] },
    { name: 'site id on github receipt', value: w({ siteId: SITE.apexOfferDesk }), codes: ['const_mismatch'] },
    { name: 'repo on netlify receipt', value: { ...signedNetlify, repo: 'antonioportfelli-boop/FRAME.9' }, codes: ['const_mismatch'] },
    { name: 'unredacted credential key', value: w({ payloadRedacted: { token: 'abc' } }), codes: ['const_mismatch'] },
    { name: 'token-shaped value in payload', value: w({ payloadRedacted: { note: 'ghp_' + 'FAKEFAKEFAKE1234' } }), codes: ['any_of_none'] },
    { name: 'payload is an array', value: w({ payloadRedacted: [] }), codes: ['type_mismatch'] },
    { name: 'signature algorithm downgraded', value: w({ signature: { alg: 'md5', hex: '' } }), codes: ['const_mismatch'] },
    { name: 'signature hex truncated', value: w({ signature: { alg: 'hmac-sha256', hex: 'abcd' } }), codes: ['any_of_none'] },
    { name: 'nx.deny with ok status', value: { ...denyReceipt, status: 'ok' }, codes: ['const_mismatch'] },
    { name: 'preview url not http', value: { ...signedNetlify, previewUrl: 'javascript:alert(1)' }, codes: ['any_of_none'] },
    { name: 'missing nonce', value: (({ nonce: _nonce, ...r }) => r)(github), codes: ['required_missing'] },
    { name: 'extra field', value: w({ extra: 'x' }), codes: ['additional_property'] },
  ],
})
