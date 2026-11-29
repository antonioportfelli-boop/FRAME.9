/**
 * Shared test helpers. No network: every transport here is an in-memory fake
 * that records the requests it receives.
 */
import { SURVEY_SNAPSHOT } from '../fixtures/survey-2026-11-29.mjs'
import { planSnapshot } from '../src/snapshot.mjs'
import { jsonClone } from '../src/util.mjs'

export const FIXED_TS = '2026-11-29T06:30:00+02:00'
export const LATER_TS = '2026-11-29T07:00:00+02:00'
export const TEST_SECRET = 'nx-test-hmac-key-not-a-credential'

export const SHA_A = 'a'.repeat(40)
export const SHA_B = 'b'.repeat(40)
export const SHA_C = 'c'.repeat(40)

export function surveyState() {
  const plan = planSnapshot(null, SURVEY_SNAPSHOT)
  if (!plan.ok) throw new Error(`survey fixture invalid: ${plan.reason}`)
  return plan.state
}

/** Mutable deep copy of the survey snapshot for tests that edit it. */
export function editableSnapshot(overrides = {}) {
  return { ...jsonClone(SURVEY_SNAPSHOT), ...overrides }
}

export function fixedClock(ts = FIXED_TS) {
  return () => ts
}

/** A clock that advances one second per call, starting at `start`. */
export function tickingClock(start = FIXED_TS) {
  let t = Date.parse(start)
  return () => {
    const iso = new Date(t).toISOString()
    t += 1000
    return iso
  }
}

/**
 * In-memory GitHub transport. `routes` maps `METHOD path` to a response or a
 * function(request) -> response. Unknown routes answer 404.
 */
export function fakeGithubTransport(routes = {}) {
  const calls = []
  return {
    calls,
    async request(req) {
      calls.push(req)
      const route = routes[`${req.method} ${req.path}`]
      if (route === undefined) return { status: 404, headers: {}, body: { message: 'Not Found' } }
      if (typeof route === 'function') return route(req)
      return route
    },
  }
}

/** In-memory Netlify transport keyed by operation name. */
export function fakeNetlifyTransport(ops = {}) {
  const calls = []
  return {
    calls,
    async request(req) {
      calls.push(req)
      const route = ops[req.operation]
      if (route === undefined) return { status: 404, body: null }
      if (typeof route === 'function') return route(req)
      return route
    },
  }
}

/** GitHub REST-shaped body for one repository. */
export function githubRepoBody({ fullName, defaultBranch = 'main', fork = false, parent = null, pushedAt = '2026-11-29T04:00:00Z' }) {
  const body = { full_name: fullName, default_branch: defaultBranch, fork, pushed_at: pushedAt }
  if (parent) body.parent = { full_name: parent }
  return body
}

export function githubBranchBody(name, sha) {
  return { name, commit: { sha } }
}

/** Replaces globalThis.fetch with a tripwire for the duration of `fn`; returns the trip count. */
export async function withFetchTripwire(fn) {
  const original = globalThis.fetch
  let tripped = 0
  globalThis.fetch = async () => {
    tripped++
    throw new Error('network access is forbidden in tests')
  }
  try {
    await fn()
  } finally {
    globalThis.fetch = original
  }
  return tripped
}
