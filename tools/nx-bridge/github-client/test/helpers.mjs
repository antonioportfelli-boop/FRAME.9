/**
 * Shared test helpers. Credentials are assembled at runtime from harmless
 * words so that no token-shaped literal exists in the source tree.
 */

import { createGitHubClient } from '../src/client.mjs'
import { createFakeGitHub } from '../fake/server.mjs'

export const NOW = Date.parse('2026-11-29T04:15:00Z')
export const USER = 'antonioportfelli-boop'
export const ORG = '3XTRINITY-CORPORATION-AND-SOFTWARE'
export const FRAME9 = Object.freeze({ owner: USER, repo: 'FRAME.9' })
export const FORGE9_SHA = '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed'
export const FRAME9_MAIN_SHA = '058293438757c6df5eb6d4d20c6562f1d318caca'

/** Opaque test credential; deliberately not shaped like any real token. */
export const TEST_TOKEN = ['nx', 'fixture', 'credential', 'for', 'tests', 'only'].join('-')

/** A value shaped like a classic PAT, built at runtime for redaction tests. */
export function patShaped() {
  return ['gh', 'p_'].join('') + 'Z'.repeat(36)
}

export function fixedClock(start = NOW) {
  let now = start
  const clock = () => now
  clock.advance = (ms) => {
    now += ms
  }
  return clock
}

/** Sleeper that records requested waits and advances the clock instead of waiting. */
export function recordingSleep(clock) {
  const waits = []
  const sleep = async (ms) => {
    waits.push(ms)
    if (clock?.advance) clock.advance(ms)
  }
  sleep.waits = waits
  return sleep
}

/**
 * Builds a fake server and a client wired to it.
 * @param {object} [opts]
 * @param {boolean} [opts.token] put TEST_TOKEN in the env and register it with the fake
 * @param {object} [opts.client] extra client options
 * @param {object} [opts.fake] extra fake options
 */
export function setup({ token = false, client = {}, fake = {} } = {}) {
  const clock = fixedClock()
  const sleep = recordingSleep(clock)
  const server = createFakeGitHub({ tokens: token ? [TEST_TOKEN] : [], clock, ...fake })
  const gh = createGitHubClient({
    transport: server.transport,
    env: token ? { GITHUB_TOKEN: TEST_TOKEN } : {},
    seed: 'nx-test-seed',
    clock,
    sleep,
    ...client,
  })
  return { gh, server, clock, sleep }
}

/** Serialises everything a caller or log could observe. */
export function observable(gh, ...results) {
  return JSON.stringify({ results, audit: gh.audit.entries(), token: gh.token, config: gh.config })
}

export function assertEnvelopeShape(assert, res) {
  assert.equal(Object.isFrozen(res), true, 'envelope is frozen')
  assert.equal(res.operational, false)
  assert.ok(['ok', 'reject', 'fail_closed'].includes(res.status), `status ${res.status}`)
  assert.ok(['read', 'deny'].includes(res.action), `action ${res.action}`)
  assert.equal(typeof res.reason, 'string')
  assert.equal(res.repro.apiVersion, 'nx-integration/v1')
  assert.match(res.digest, /^[0-9a-f]{64}$/)
  if (res.status !== 'ok') assert.equal(res.output, null)
}
