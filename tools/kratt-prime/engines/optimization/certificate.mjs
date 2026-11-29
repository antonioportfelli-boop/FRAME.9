/**
 * Independent checkers. They re-derive everything from the parsed problem and never trust solver state.
 *  - checkSolution: exact feasibility of a point (bounds, integrality, every constraint).
 *  - checkFarkas:  a multiplier vector proves a box is LP-infeasible.
 *  - checkTree:    a branch-and-bound tree proves no integer point exists (complementary integer splits,
 *                  every leaf closed by an empty domain or a valid Farkas certificate).
 */
import { ZERO, ONE, add, mul, cmp, sign, isInt, parseRational, rat } from './rational.mjs'

const dot = (a, x) => a.reduce((s, v, j) => add(s, mul(v, x[j])), ZERO)

export function checkSolution(problem, x) {
  const { vars, constraints } = problem
  if (!Array.isArray(x) || x.length !== vars.length) return { ok: false, reason: 'arity' }
  for (let j = 0; j < vars.length; j++) {
    if (cmp(x[j], vars[j].lo) < 0 || cmp(x[j], vars[j].hi) > 0) return { ok: false, reason: `bound:${vars[j].name}` }
    if (vars[j].integer && !isInt(x[j])) return { ok: false, reason: `integrality:${vars[j].name}` }
  }
  for (const c of constraints) {
    const k = cmp(dot(c.coef, x), c.rhs)
    if ((c.op === '<=' && k > 0) || (c.op === '>=' && k < 0) || (c.op === '=' && k !== 0)) return { ok: false, reason: `constraint:${c.id}` }
  }
  return { ok: true, reason: 'feasible' }
}

/** cert = { multipliers: { [constraintId]: 'p/q' } }, box = { lo: Rat[], hi: Rat[] } */
export function checkFarkas(problem, cert, box) {
  const { vars, constraints } = problem
  if (!cert || typeof cert.multipliers !== 'object') return { ok: false, reason: 'no_multipliers' }
  let g = vars.map(() => ZERO)
  let h = ZERO
  for (const c of constraints) {
    const raw = cert.multipliers[c.id]
    if (raw === undefined) continue
    const m = parseRational(raw)
    if (!m) return { ok: false, reason: `bad_multiplier:${c.id}` }
    if ((c.op === '>=' && sign(m) < 0) || (c.op === '<=' && sign(m) > 0)) return { ok: false, reason: `sign:${c.id}` }
    g = g.map((v, j) => add(v, mul(m, c.coef[j])))
    h = add(h, mul(m, c.rhs))
  }
  const boxMax = g.reduce((s, v, j) => add(s, mul(v, sign(v) > 0 ? box.hi[j] : box.lo[j])), ZERO)
  return cmp(boxMax, h) < 0 ? { ok: true, reason: 'farkas_valid', boxMax, rhs: h } : { ok: false, reason: 'not_contradictory' }
}

export function checkTree(problem, tree) {
  const { vars } = problem
  if (!tree || !Array.isArray(tree.nodes) || tree.nodes.length === 0) return { ok: false, reason: 'empty_tree' }
  const byId = new Map(tree.nodes.map((nd) => [nd.id, nd]))
  const kids = new Map()
  for (const nd of tree.nodes) {
    if (nd.parent === null) continue
    if (!byId.has(nd.parent)) return { ok: false, reason: `orphan:${nd.id}` }
    kids.set(nd.parent, [...(kids.get(nd.parent) ?? []), nd])
  }
  const root = tree.nodes.filter((nd) => nd.parent === null)
  if (root.length !== 1) return { ok: false, reason: 'need_one_root' }
  const stack = [{ nd: root[0], lo: vars.map((v) => v.lo), hi: vars.map((v) => v.hi) }]
  let leaves = 0
  while (stack.length) {
    const { nd, lo, hi } = stack.pop()
    const ch = kids.get(nd.id) ?? []
    if (ch.length === 0) {
      leaves++
      const empty = lo.some((l, j) => cmp(l, hi[j]) > 0)
      if (empty) continue
      if (nd.outcome !== 'infeasible') return { ok: false, reason: `open_leaf:${nd.id}` }
      const f = checkFarkas(problem, nd.certificate, { lo, hi })
      if (!f.ok) return { ok: false, reason: `leaf:${nd.id}:${f.reason}` }
      continue
    }
    if (ch.length !== 2) return { ok: false, reason: `arity:${nd.id}` }
    const [a, b] = ch[0].branch.op === '<=' ? ch : [ch[1], ch[0]]
    const j = vars.findIndex((v) => v.name === a.branch.var)
    const k = parseRational(a.branch.value)
    if (j < 0 || !vars[j].integer || b.branch.var !== a.branch.var || a.branch.op !== '<=' || b.branch.op !== '>=') return { ok: false, reason: `split:${nd.id}` }
    if (!k || !isInt(k) || cmp(parseRational(b.branch.value) ?? rat(0), add(k, ONE)) !== 0) return { ok: false, reason: `gap:${nd.id}` }
    stack.push({ nd: a, lo, hi: hi.map((v, i) => (i === j ? (cmp(k, v) < 0 ? k : v) : v)) })
    stack.push({ nd: b, lo: lo.map((v, i) => (i === j ? (cmp(add(k, ONE), v) > 0 ? add(k, ONE) : v) : v)), hi })
  }
  return { ok: true, reason: 'tree_valid', leaves }
}
