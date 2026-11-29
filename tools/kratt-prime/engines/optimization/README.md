# KRATT_PRIME optimization engine (BUILD-25K L06)

Offline library. Not wired into anything and `operational` is always `false`. It makes no network
calls, does no filesystem writes, reads no `process.env`, spawns no child processes and uses no `eval`.

## API
`run(request)` from `index.mjs` follows `/workspace/command/build-25k/ENGINE-API.md` (local copy of the
helpers in `api.mjs`). It never throws, fails closed on malformed or hostile input, and is byte-identical
for the same `budget.seed` and input.

```js
run({ requestId: 'r1', engine: 'optimization', budget: { computeUnits: 500, deadlineMs: 500, seed: 's' },
  input: {
    variables: [{ name: 'x', lo: 0, hi: 10, type: 'integer' }, { name: 'y', lo: 0, hi: 10, type: 'integer' }],
    constraints: ['cap: x + y <= 6', { id: 'mix', expr: '5x + 9y <= 45' }],
    objectives: [{ id: 'profit', sense: 'max', expr: '5x + 8y' }],   // 0 = feasibility, 2 = Pareto
    search: { strategy: 'best_first', branching: 'most_fractional' },
  } })
```

`runEqualBudget({ requests, computeUnits, deadlineMs })` runs up to 8 requests under the *same* budget and
returns a ledger (`fair`, per-entry `computeUnitsBudget` / `computeUnitsUsed`, `ledgerDigest`).

## Method
| Piece | File | Notes |
|---|---|---|
| Language | `language.mjs` | Hand-written tokenizer (numbers, identifiers, `+ - *`, `<= >= =`). Exact decimals and `p/q`. Every variable needs finite bounds. At most 24 vars, 48 constraints, 2 objectives. |
| Arithmetic | `rational.mjs` | BigInt rationals, so there are no float tolerances. |
| LP | `simplex.mjs` | Two-phase dense simplex with Bland's rule. Farkas multipliers come from the phase-1 duals. |
| Search | `search.mjs` | Branch-and-bound, best-first or depth-first. Ties are broken by a PRNG seeded from `budget.seed`. |
| Pareto | `pareto.mjs` | Epsilon-constraint, exact when the second objective uses only integer variables (fails closed otherwise). |
| Certificates | `certificate.mjs` | Independent checkers for solution feasibility, Farkas validity and full B&B-tree coverage. |
| Budget | `budget.mjs` | Logical ticks only, no wall clock. 1 pivot = 1 node = 1 compute unit = 1 logical ms. Limit = min(computeUnits, deadlineMs). The meter refuses rather than overruns. |

## Outcomes
| `output.outcome` | `status` | Meaning |
|---|---|---|
| `optimal` / `feasible` / `front_complete` | `ok` | Proven, and re-checked by `certificate.mjs`. |
| `infeasible` | `reject` | `output.certificate` is a branch-and-bound tree whose leaves are each closed by a verified Farkas vector or an empty domain. |
| `budget_exhausted` | `reject` | Returns `bestSoFar` (re-checked feasible, or `null`), `bestBound` and an interval uncertainty. It is never claimed optimal. |

`independentCriticism` is `['not_run']`. The built-in checkers are self-checks, not independent criticism.

## Test
```
node --test scripts/kratt-prime.test.mjs tools/kratt-prime/engines/optimization/**/*.test.mjs
```
