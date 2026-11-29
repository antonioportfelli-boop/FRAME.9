/**
 * Argument trees, objection tracing, multi-hypothesis compare and critic pass.
 *
 * Tree semantics (bipolar, deterministic):
 *   base(node)       = rater score x product(assumption confidences) x derivation gate
 *   eff(objection)   = base x (1 - noisyOr(eff(active counter-objections)))
 *   eff(warrant)     = base x (1 - noisyOr(eff(active undercutters on it)))
 *   support          = noisyOr(eff(warrants)); attack = noisyOr(eff(active rebuttals))
 *   net              = support - attack; verdict by +/- VERDICT_THRESHOLD
 * The derivation gate is 0 when the cited derivation is invalid or proves the
 * wrong goal (warrant -> claim formula, rebuttal -> ~claim formula).
 */
import { canonicalize, sha256Hex } from './api.mjs'
import { RaterError } from './errors.mjs'
import { not, round, sameFormula } from './logic.mjs'

export const VERDICT_THRESHOLD = 0.15
export const LOW_CONFIDENCE = 0.6

/**
 * Default deterministic heuristic rater: author weight, discounted when a node
 * has no backing and when its backing cites no registered source.
 */
export const heuristicRater = Object.freeze({
  id: 'heuristic-v1',
  rate(f) {
    const backing = f.backingCount === 0 ? 0.6 : Math.min(1, 0.8 + 0.1 * f.backingCount)
    const cited = f.citedCount > 0 ? 1 : 0.9
    return f.weight * backing * cited
  },
})

export const noisyOr = (xs) => 1 - xs.reduce((p, x) => p * (1 - x), 1)
export const verdictOf = (net) => (net >= VERDICT_THRESHOLD ? 'accepted' : net <= -VERDICT_THRESHOLD ? 'rejected' : 'undecided')

function features(node, kind) {
  return Object.freeze({
    kind,
    id: node.id,
    text: node.text,
    weight: node.weight,
    backingCount: node.backing.length,
    citedCount: node.backing.filter((b) => b.source !== null).length,
    hasDerivation: node.derivation !== null,
  })
}

function callRater(rater, f, meter) {
  meter.tick()
  let v
  try {
    v = rater.rate(f)
  } catch {
    throw new RaterError(`rater_threw:${rater.id}`)
  }
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 1) throw new RaterError(`rater_out_of_range:${rater.id}`)
  return round(v)
}

/** Flatten top-level objections and their counters in pre-order (parents first). */
export function flattenObjections(objections, parents = []) {
  return objections.flatMap((o) => [{ node: o, path: parents }, ...flattenObjections(o.objections, [...parents, o.id])])
}

/**
 * Evaluate one hypothesis. `ctx` = { raters, assumptions: Map, derivations: Map, meter }.
 * Returns the full evaluation, including the objection trace and reversals.
 */
export function evaluateHypothesis(h, ctx) {
  const { raters, meter } = ctx
  const flat = flattenObjections(h.objections)
  const gateNotes = []
  const nodeInfo = new Map()

  const expectedGoal = (node, kind) => {
    if (kind === 'warrant') return h.claim.formula
    if (kind === 'rebuttal') return h.claim.formula ? not(h.claim.formula) : null
    return undefined // undercutters / counters: any valid derivation is acceptable
  }
  const describe = (node, kind) => {
    const f = features(node, kind === 'warrant' ? 'warrant' : 'objection')
    const scores = raters.map((r) => callRater(r, f, meter))
    const used = new Set(node.assumptions)
    let gate = 1
    if (node.derivation !== null) {
      const d = ctx.derivations.get(node.derivation)
      const goal = expectedGoal(node, kind)
      if (!d.valid) {
        gate = 0
        gateNotes.push(`${h.id}/${node.id}: cites invalid derivation ${d.id} (${d.reason}); strength forced to 0`)
      } else if (goal === null || (goal !== undefined && !sameFormula(d.goalFormula, goal))) {
        gate = 0
        gateNotes.push(`${h.id}/${node.id}: derivation ${d.id} proves ${d.goal}, not the ${kind === 'warrant' ? 'claim' : 'claim negation'}; strength forced to 0`)
      } else d.assumptionsUsed.forEach((a) => used.add(a))
    }
    const assumptionFactor = [...used].sort().reduce((p, a) => p * ctx.assumptions.get(a).confidence, 1)
    const base = scores.map((s) => round(s * assumptionFactor * gate))
    nodeInfo.set(node.id, { scores, base, assumptions: [...used].sort(), gate })
  }
  h.warrants.forEach((w) => describe(w, 'warrant'))
  flat.forEach(({ node }) => describe(node, node.kind))

  // Evaluate with rater index `r` (-1 = mean of raters) under an active-objection set.
  const baseOf = (id, r) => {
    const b = nodeInfo.get(id).base
    return r >= 0 ? b[r] : b.reduce((s, x) => s + x, 0) / b.length
  }
  const evaluate = (r, active, excludeWarrant = null) => {
    const eff = (o) => {
      meter.tick()
      return baseOf(o.id, r) * (1 - noisyOr(o.objections.filter((c) => active.has(c.id)).map(eff)))
    }
    const activeTop = h.objections.filter((o) => active.has(o.id))
    const warrants = h.warrants
      .filter((w) => w.id !== excludeWarrant)
      .map((w) => {
        meter.tick()
        const under = activeTop.filter((o) => o.kind === 'undercutter' && o.target === w.id).map(eff)
        return { id: w.id, strength: round(baseOf(w.id, r) * (1 - noisyOr(under))) }
      })
    const objections = activeTop.map((o) => ({ id: o.id, kind: o.kind, target: o.target, strength: round(eff(o)) }))
    const support = round(noisyOr(warrants.map((w) => w.strength)))
    const attack = round(noisyOr(objections.filter((o) => o.kind === 'rebuttal').map((o) => o.strength)))
    const net = round(support - attack)
    return { support, attack, net, verdict: verdictOf(net), warrants, objections }
  }

  const all = new Set(flat.map((x) => x.node.id))
  const final = evaluate(-1, all)
  const baseline = evaluate(-1, new Set())

  // Objection trace: activate objections one at a time (pre-order) and record verdict changes.
  const trace = []
  const reversals = []
  const active = new Set()
  let prev = baseline
  for (const { node, path } of flat) {
    active.add(node.id)
    const cur = evaluate(-1, active)
    trace.push({ activated: node.id, kind: node.kind, net: cur.net, verdict: cur.verdict })
    if (cur.verdict !== prev.verdict) {
      const record = {
        hypothesis: h.id,
        by: node.id,
        kind: node.kind,
        target: node.target,
        path,
        from: prev.verdict,
        to: cur.verdict,
        netBefore: prev.net,
        netAfter: cur.net,
        derivation: node.derivation,
        sources: node.backing.map((b) => b.source).filter((s) => s !== null),
        assumptions: nodeInfo.get(node.id).assumptions,
      }
      reversals.push({ ...record, digest: sha256Hex(canonicalize(record)) })
    }
    prev = cur
  }

  // Rater spread: evaluate the full tree once per rater.
  const perRater = raters.map((rt, i) => ({ rater: rt.id, net: evaluate(i, all).net }))
  const nets = perRater.map((p) => p.net)
  const usedAssumptions = [...new Set([...nodeInfo.values()].flatMap((n) => n.assumptions))].sort()
  const widen = Math.min(0.5, 0.05 * h.residualUncertainty.length + 0.1 * usedAssumptions.reduce((s, a) => s + (1 - ctx.assumptions.get(a).confidence), 0))
  const bounds = { lo: round(Math.max(-1, Math.min(...nets, final.net) - widen)), hi: round(Math.min(1, Math.max(...nets, final.net) + widen)), unit: 'net_support' }

  // Single point of failure: does dropping the strongest warrant change an accepted verdict?
  let pivotalWarrant = null
  if (final.verdict === 'accepted' && final.warrants.length > 0) {
    const strongest = [...final.warrants].sort((a, b) => b.strength - a.strength || (a.id < b.id ? -1 : 1))[0]
    if (evaluate(-1, all, strongest.id).verdict !== 'accepted') pivotalWarrant = strongest.id
  }

  return {
    id: h.id,
    claim: { text: h.claim.text, formula: h.claim.formula },
    verdict: final.verdict,
    net: final.net,
    support: final.support,
    attack: final.attack,
    baseline: { net: baseline.net, verdict: baseline.verdict },
    warrants: final.warrants,
    objections: final.objections,
    trace,
    reversals,
    raters: perRater,
    bounds,
    assumptionsUsed: usedAssumptions,
    residualUncertainty: h.residualUncertainty,
    pivotalWarrant,
    gateNotes,
    unbacked: [...h.warrants, ...flat.map((x) => x.node)].filter((n) => n.backing.length === 0).map((n) => n.id),
    unansweredStrong: final.objections.filter((o) => o.strength >= 0.5 && h.objections.find((x) => x.id === o.id).objections.length === 0).map((o) => o.id),
  }
}

/** Rank hypotheses by net support. Exact ties break on sha256(seed:id), then id. */
export function compareHypotheses(evals, seed, meter) {
  const tie = (id) => sha256Hex(`${seed}:${id}`)
  const ranking = evals
    .map((e) => {
      meter.tick()
      return { id: e.id, net: e.net, verdict: e.verdict, tieKey: tie(e.id) }
    })
    .sort((a, b) => b.net - a.net || (a.tieKey < b.tieKey ? -1 : a.tieKey > b.tieKey ? 1 : a.id < b.id ? -1 : 1))
    .map(({ id, net, verdict }, i) => ({ rank: i + 1, id, net, verdict }))
  const margin = ranking.length > 1 ? round(ranking[0].net - ranking[1].net) : null
  return { leader: ranking[0].id, ranking, margin, decisive: margin === null ? ranking[0].verdict !== 'undecided' : margin >= VERDICT_THRESHOLD }
}

/**
 * Critic pass. Any actor may *propose* criticism; the critic never validates.
 * Returns findings as plain strings for `independentCriticism`.
 */
export function critic({ evals, derivations, assumptions, compare, citations }, { actorId }, meter) {
  const findings = []
  const add = (s) => {
    meter.tick()
    findings.push(s)
  }
  for (const d of derivations) if (!d.valid) add(`derivation ${d.id} invalid: ${d.reason}${d.steps.find((s) => !s.ok) ? ` at step ${d.steps.find((s) => !s.ok).id} (${d.steps.find((s) => !s.ok).reason})` : ''}`)
  const used = new Set(evals.flatMap((e) => e.assumptionsUsed))
  for (const a of assumptions) {
    if (!used.has(a.id)) add(`assumption ${a.id} registered but unused`)
    else if (a.confidence < LOW_CONFIDENCE) add(`assumption ${a.id} is load-bearing with low confidence ${a.confidence}`)
  }
  for (const e of evals) {
    e.gateNotes.forEach(add)
    e.unbacked.forEach((n) => add(`${e.id}/${n}: no backing`))
    e.unansweredStrong.forEach((o) => add(`${e.id}/${o}: strong objection has no counter-objection`))
    if (e.pivotalWarrant) add(`${e.id}: verdict hinges on single warrant ${e.pivotalWarrant}`)
    e.reversals.forEach((r) => add(`${e.id}: verdict ${r.from} -> ${r.to} after ${r.kind} ${r.by} (net ${r.netBefore} -> ${r.netAfter})`))
    if (e.bounds.lo < VERDICT_THRESHOLD && e.bounds.hi > -VERDICT_THRESHOLD && e.verdict !== 'undecided') add(`${e.id}: uncertainty interval [${e.bounds.lo}, ${e.bounds.hi}] crosses the undecided band`)
  }
  if (!compare.decisive) add(`hypotheses not separated: margin ${compare.margin}`)
  if (citations.length === 0) add('no registered source is cited by any backing')
  if (findings.length === 0) add('critic ran: no findings')
  return { proposedBy: actorId, validated: false, findings }
}
