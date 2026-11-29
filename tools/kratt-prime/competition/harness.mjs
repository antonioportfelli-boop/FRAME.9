/**
 * KRATT_PRIME offline competition harness (MEGALITHIC-v1.0 rules, fixture engines only).
 *
 * runCompetition({ profiles, budgetPerProfile, cases, seed, engines, validator?, judge? })
 *
 * Rules enforced:
 * - equal_compute_budget: one compute cap per case for every profile; unequal maps are rejected;
 *   every engine call is metered and calls beyond the cap are refused.
 * - blind_evaluation: the judge receives seeded-shuffled opaque entry ids and answers only.
 * - independent_validation: a validator that is not, and does not share code with, any competitor.
 * - reproducibility: same inputs + seed => same ranking digest (see replayCompetition).
 * - evidence_required: an `ok` submission without bound evidence is disqualified, never ranked.
 *
 * Offline and inert: `operational:false`, `implemented:false`. Never throws.
 */
import { COMPETITION_PROFILES, canonicalize, deepFreeze, failClosed, isPlainObject, seededRandom, sha256Hex } from './api.mjs'
import { PROFILES } from './profiles.mjs'
import { INDEPENDENT_VALIDATOR } from './validator.mjs'
import { blindJudge } from './judge.mjs'

export const HARNESS_VERSION = 'kratt-competition/v1'
const DEADLINE_MS = 1000

const done = (status, reason, extra = {}) =>
  deepFreeze({ operational: false, implemented: false, harness: HARNESS_VERSION, status, reason, ranking: [], disqualified: [], digest: null, ...extra })

function resolveProfiles(profiles) {
  if (!Array.isArray(profiles) || profiles.length < 2) return { error: 'profiles_need_at_least_two' }
  const out = []
  for (const p of profiles) {
    if (typeof p === 'string' && !Object.hasOwn(PROFILES, p)) return { error: 'profile_id_unknown' }
    const prof = typeof p === 'string' ? PROFILES[p] : p
    if (prof === null || typeof prof !== 'object' || typeof prof.id !== 'string' || typeof prof.solve !== 'function') return { error: 'profile_invalid' }
    if (!COMPETITION_PROFILES.includes(prof.id)) return { error: 'profile_id_unknown' }
    if (out.some((q) => q.id === prof.id)) return { error: 'profile_id_duplicate' }
    out.push(prof)
  }
  return { list: out }
}

function resolveBudget(budgetPerProfile, ids) {
  const ok = (n) => typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 1e6
  if (typeof budgetPerProfile === 'number') return ok(budgetPerProfile) ? { units: budgetPerProfile } : { error: 'budget_invalid' }
  if (!isPlainObject(budgetPerProfile)) return { error: 'budget_invalid' }
  const keys = Object.keys(budgetPerProfile).sort()
  if (canonicalize(keys) !== canonicalize([...ids].sort())) return { error: 'budget_profiles_mismatch' }
  const values = keys.map((k) => budgetPerProfile[k])
  if (!values.every(ok)) return { error: 'budget_invalid' }
  if (new Set(values).size !== 1) return { error: 'unequal_compute_budget' }
  return { units: values[0] }
}

function validCases(cases) {
  if (!Array.isArray(cases) || cases.length === 0 || cases.length > 256) return false
  const seen = new Set()
  for (const c of cases) {
    if (!isPlainObject(c) || typeof c.id !== 'string' || c.id === '' || seen.has(c.id)) return false
    seen.add(c.id)
    const cands = c.public?.candidates
    if (!Array.isArray(cands) || cands.length < 2 || !cands.every((x) => isPlainObject(x) && typeof x.id === 'string')) return false
    if (!isPlainObject(c.hidden?.realized)) return false
  }
  return true
}

function checkIndependence(validator, profiles) {
  if (!validator || typeof validator.id !== 'string' || validator.id === '' || typeof validator.validate !== 'function') return 'validator_invalid'
  for (const p of profiles) {
    if (validator === p || validator.id === p.id || validator.validate === p.solve) return 'validator_not_independent'
  }
  if (COMPETITION_PROFILES.includes(validator.id)) return 'validator_not_independent'
  return null
}

/** Metered engine access for one profile on one case. Records every call. */
function meter({ engines, units, seed, profileId, caseId }) {
  const trace = []
  let spent = 0
  let refused = 0
  const call = (engine, input, requested) => {
    try {
      const eng = Object.hasOwn(engines, engine) ? engines[engine] : null
      if (!eng || typeof eng.run !== 'function') return failClosed('engine_unknown')
      if (!Number.isInteger(requested) || requested <= 0) return failClosed('compute_request_invalid')
      if (spent + requested > units) {
        refused++
        return failClosed('budget_exhausted', { status: 'reject' })
      }
      const request = deepFreeze({
        requestId: `${profileId}/${caseId}/${trace.length}`,
        engine,
        input: JSON.parse(JSON.stringify(input ?? null)),
        budget: { computeUnits: requested, deadlineMs: DEADLINE_MS, seed: `${seed}:${caseId}` },
      })
      let result
      try {
        result = eng.run(request)
      } catch {
        result = failClosed('engine_threw')
      }
      const used = Number(result?.computeUnitsUsed)
      const charge = Number.isFinite(used) && used >= 0 && used <= requested ? used : requested
      if (!(Number.isFinite(used) && used <= requested) && result?.status === 'ok') result = failClosed('engine_overspent')
      spent += charge
      trace.push({ request, result })
      return result
    } catch {
      return failClosed('meter_error')
    }
  }
  return { call, trace, spent: () => spent, refused: () => refused, remaining: () => units - spent }
}

function hasEvidence(sub) {
  const ev = sub?.evidence
  return (
    isPlainObject(ev) &&
    Array.isArray(ev.statements) && ev.statements.some((s) => typeof s === 'string' && s !== '') &&
    Array.isArray(ev.digests) && ev.digests.length > 0
  )
}

function playOne(profile, kase, ctxArgs, validator) {
  const m = meter(ctxArgs)
  const caseView = deepFreeze(JSON.parse(JSON.stringify({ id: kase.id, candidates: kase.public.candidates })))
  let submission
  try {
    submission = profile.solve(Object.freeze({ case: caseView, budget: ctxArgs.units, call: m.call, remaining: m.remaining }))
  } catch {
    return { reason: 'profile_error' }
  }
  if (!isPlainObject(submission)) return { reason: 'submission_invalid' }
  if (submission.status !== 'ok') return { reason: `submission_${String(submission.status)}` }
  if (m.spent() > ctxArgs.units) return { reason: 'budget_exceeded' }
  if (!hasEvidence(submission)) return { reason: 'evidence_missing' }
  let verdict
  try {
    verdict = validator.validate({ submission, trace: m.trace, budget: ctxArgs.units, caseView })
  } catch {
    verdict = null
  }
  if (!verdict || verdict.valid !== true) return { reason: `validator_rejected:${verdict?.reason ?? 'no_verdict'}` }
  return { answer: submission.answer, spent: m.spent() }
}

/** Seeded shuffle + opaque ids so neither order nor id reveals the profile. */
function blindEntries(seed, caseId, plays) {
  const rand = seededRandom(seed, `blind:${caseId}`)
  const order = plays.map((p, i) => ({ p, k: rand(), i })).sort((a, b) => a.k - b.k || a.i - b.i)
  return order.map(({ p }, idx) => ({ entryId: sha256Hex(`${seed}|${caseId}|slot:${idx}`).slice(0, 16), answer: p.answer, profileId: p.profileId }))
}

export function runCompetition(args) {
  try {
    if (!isPlainObject(args)) return done('fail_closed', 'args_invalid')
    const { profiles, budgetPerProfile, cases, seed, engines } = args
    if (typeof seed !== 'string' || seed === '' || seed.length > 256) return done('fail_closed', 'seed_invalid')
    if (engines === null || typeof engines !== 'object' || Array.isArray(engines)) return done('fail_closed', 'engines_invalid')
    if (!validCases(cases)) return done('fail_closed', 'cases_invalid')
    const resolved = resolveProfiles(profiles)
    if (resolved.error) return done('reject', resolved.error)
    const list = resolved.list
    const ids = list.map((p) => p.id)
    const budget = resolveBudget(budgetPerProfile, ids)
    if (budget.error) return done('reject', budget.error)
    const validator = args.validator ?? INDEPENDENT_VALIDATOR
    const indep = checkIndependence(validator, list)
    if (indep) return done('reject', indep)
    const judge = args.judge ?? blindJudge
    if (typeof judge !== 'function' || list.some((p) => p.solve === judge)) return done('reject', 'judge_invalid')

    const disqualified = new Map()
    const answers = {}
    for (const kase of cases) {
      answers[kase.id] = {}
      for (const p of list) {
        if (disqualified.has(p.id)) continue
        const r = playOne(p, kase, { engines, units: budget.units, seed, profileId: p.id, caseId: kase.id }, validator)
        if (r.reason) disqualified.set(p.id, { profileId: p.id, caseId: kase.id, reason: r.reason })
        else answers[kase.id][p.id] = r.answer
      }
    }

    const totals = Object.fromEntries(ids.filter((id) => !disqualified.has(id)).map((id) => [id, 0]))
    const perCase = []
    for (const kase of cases) {
      const plays = Object.keys(totals).map((profileId) => ({ profileId, answer: answers[kase.id][profileId] }))
      if (plays.length === 0) break
      const entries = blindEntries(seed, kase.id, plays)
      const judgeInput = deepFreeze({
        caseId: kase.id,
        case: JSON.parse(JSON.stringify({ candidates: kase.public.candidates, hidden: kase.hidden })),
        entries: entries.map(({ entryId, answer }) => ({ entryId, answer })),
      })
      let scores
      try {
        scores = judge(judgeInput)
      } catch {
        scores = null
      }
      if (!isPlainObject(scores)) return done('fail_closed', 'judge_failed')
      const row = {}
      for (const e of entries) {
        const s = scores[e.entryId]
        if (typeof s !== 'number' || !Number.isFinite(s) || s < 0 || s > 1) return done('fail_closed', 'judge_score_invalid')
        totals[e.profileId] += s
        row[e.profileId] = { answer: e.answer, score: s }
      }
      perCase.push({ caseId: kase.id, results: row })
    }

    const ranking = Object.entries(totals)
      .map(([profileId, score]) => ({ profileId, score: Math.round(score * 1e6) / 1e6 }))
      .sort((a, b) => b.score - a.score || (a.profileId < b.profileId ? -1 : 1))
      .map((r, i) => ({ rank: i + 1, ...r }))
    const dq = [...disqualified.values()].sort((a, b) => (a.profileId < b.profileId ? -1 : 1))
    const digest = sha256Hex(canonicalize({ harness: HARNESS_VERSION, seed, budget: budget.units, ranking, disqualified: dq, perCase }))
    return done('ok', 'competition_complete', { seed, budgetPerProfile: budget.units, ranking, disqualified: dq, perCase, digest })
  } catch {
    return done('fail_closed', 'harness_internal_error')
  }
}

/** Re-run with the same arguments and compare digests. */
export function replayCompetition(args, expectedDigest) {
  const again = runCompetition(args)
  return deepFreeze({ reproducible: again.status === 'ok' && again.digest === expectedDigest, digest: again.digest })
}
