/**
 * Deterministic fixture builders for audit tests. No secrets live here: the
 * webhook HMAC key below is an obviously fake test value that does not match any
 * credential shape, and every secret-shaped string used by tests is generated at
 * runtime from a seeded PRNG (see secret-generators.mjs).
 */
import { buildReceipt } from '../../_common/webhook-receipt.mjs'
import { createAuditService } from '../../src/service.mjs'
import { createSteppingClock } from '../../src/clock.mjs'
import { createMemorySink } from '../../src/sinks/memory-sink.mjs'

/** Fake HMAC key for test receipts (not a credential; no secret prefix or entropy). */
export const TEST_HMAC_KEY = 'unit-test-hmac-key'

export const FIXTURE_REPO = 'antonioportfelli-boop/FRAME.9'
export const FIXTURE_REPO_ORG = '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-AURA-ULTIMA'
export const FIXTURE_SITE_ID = '1082c1a5-9e71-43ca-a70d-cf4c1c30c942'
export const FIXTURE_SITE_ID_2 = 'f07f0144-9ba2-40b2-a151-840932c4142f'
export const FIXTURE_DEPLOY_ID = '6b09b607805084bf9ffa1a49'
export const FIXTURE_START = '2026-11-29T04:00:00.000Z'

/** A service with a stepping clock (1s per read) and a memory sink. */
export function makeService(overrides = {}) {
  return createAuditService({
    clock: createSteppingClock({ start: FIXTURE_START, stepMs: 1000 }),
    sink: createMemorySink(),
    seed: 'fixture-seed',
    ...overrides,
  })
}

/** A valid client_call input. */
export function clientCall(overrides = {}) {
  return {
    kind: 'client_call',
    actor: 'steel-kernel',
    requestId: 'req-0001',
    repo: FIXTURE_REPO,
    payload: { source: 'github', operation: 'repos.get', method: 'GET', httpStatus: 200, durationMs: 12 },
    ...overrides,
  }
}

/** One valid input per audit kind. */
export function inputsByKind() {
  return {
    client_call: clientCall(),
    webhook: {
      kind: 'webhook',
      actor: 'webhook-ingress',
      requestId: 'req-hook-1',
      repo: FIXTURE_REPO,
      payload: { source: 'github', type: 'github.push', receiptId: 'nxr_00000000000000000000000000000001' },
    },
    deny: {
      kind: 'deny',
      actor: 'policy',
      requestId: 'req-deny-1',
      payload: { sideEffect: 'merge', reason: 'denied_side_effect', source: 'github' },
    },
    mock: {
      kind: 'mock',
      actor: 'openai-adapter',
      requestId: 'req-mock-1',
      payload: { source: 'openai', seed: 'seed-1', model: 'gpt-4o-mini' },
    },
    error: {
      kind: 'error',
      actor: 'netlify-client',
      requestId: 'req-err-1',
      siteId: FIXTURE_SITE_ID,
      payload: { code: 'http_403', message: 'forbidden', source: 'netlify' },
    },
  }
}

/** Deterministic NxReceipt (fixed id, ts, nonce) signed with the fake test key. */
export function makeReceipt(n = 1, overrides = {}) {
  const hex = n.toString(16).padStart(32, '0')
  return buildReceipt({
    id: `nxr_${hex}`,
    ts: `2026-11-29T04:${String(n % 60).padStart(2, '0')}:00.000Z`,
    source: 'netlify',
    type: 'netlify.deploy_preview',
    siteId: FIXTURE_SITE_ID,
    deployId: FIXTURE_DEPLOY_ID,
    previewUrl: 'https://deploy-preview-1--kratt-fabric.netlify.app',
    requestId: `req-rcpt-${n}`,
    seed: `seed-${n}`,
    payload: { state: 'ready', context: 'deploy-preview', commit_ref: 'a'.repeat(40) },
    nonce: `nxn_${hex}`,
    secret: TEST_HMAC_KEY,
    ...overrides,
  })
}

/** Append `count` client calls, varying actor/repo/request ids. Returns envelopes. */
export async function seedEntries(service, count, { actors = ['steel-kernel', 'ci-bot', 'webhook-ingress'] } = {}) {
  const out = []
  for (let i = 0; i < count; i++) {
    out.push(
      await service.append(
        clientCall({
          actor: actors[i % actors.length],
          requestId: `req-${String(i + 1).padStart(4, '0')}`,
          repo: i % 2 === 0 ? FIXTURE_REPO : FIXTURE_REPO_ORG,
          payload: { source: i % 3 === 0 ? 'netlify' : 'github', operation: 'repos.get', index: i },
        }),
      ),
    )
  }
  return out
}

/** Copy an entry list into plain mutable objects (for tamper tests). */
export function mutableCopy(entries) {
  return JSON.parse(JSON.stringify(entries))
}

/** Flip one bit in the hex char at `pos` of a hex string. */
export function flipHexBit(hex, pos = 0, bit = 1) {
  const c = parseInt(hex[pos], 16) ^ bit
  return hex.slice(0, pos) + c.toString(16) + hex.slice(pos + 1)
}

/** Flip one bit of the char at `pos` in an arbitrary string. */
export function flipCharBit(s, pos = 0) {
  return s.slice(0, pos) + String.fromCharCode(s.charCodeAt(pos) ^ 1) + s.slice(pos + 1)
}
