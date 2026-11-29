# KRATT_PRIME reasoning engine (offline library, inactive)

BUILD-25K lane L02. Structured, deterministic reasoning — **not** a model call and
not wired into FRAME.9 runtime. `operational` is always `false`; nothing here
activates KRATT_PRIME, an agent, or an integration.

```js
import { run, validate, createEngine } from './index.mjs'
const result = run({ requestId, engine: 'reasoning', input, budget: { computeUnits, deadlineMs, seed }, actorId })
```

`run(request)` implements ENGINE-API `kratt-engine/v1`: it never throws; malformed,
hostile (accessors, proxies, cycles, `__proto__` keys, exotic prototypes, oversize)
or wrong-engine requests return `fail_closed`; logical budget overflow returns
`reject` with partial `computeUnitsUsed`. One tick = one compute unit = one logical
millisecond, so `deadlineMs` is enforced without a wall clock.

## Input
- `question`, `hypotheses[]` (1–8), optional `sources[]`, `assumptions[]` (register
  with confidence and optional formula), `premises[]`, `derivations[]`.
- Formulas: `{op:'atom',name}`, `{op:'not',arg}`, `{op:'and'|'or'|'implies',left,right}`.
- Derivation steps name a rule — `premise`, `assumption`, `modus_ponens`,
  `modus_tollens`, `and_elim`, `and_intro`, `or_elim` (disjunctive syllogism),
  `case_split`, `double_negation` — and may only cite earlier steps.
- Hypothesis = argument tree: `claim`, `warrants[]` (weight, backing, assumptions,
  derivation), top-level `objections[]` (`rebuttal` of the claim or `undercutter`
  of a warrant) with nested counter-objections, `residualUncertainty[]`.

## Output
Per hypothesis: verdict, net support, baseline (no objections), objection trace and
`reversals[]` (who flipped the verdict, from/to, net before/after, derivation,
sources, assumptions, sha256 digest); multi-hypothesis `compare`; the checked
derivations; the assumption register with `usedBy`; critic findings (also in
`independentCriticism`). `citations` lists registered sources referenced by backing
or premises; it is empty only when none are referenced (noted in `uncertainty`).

## Raters and validation
`createEngine({ raters: [{ id, rate(features) -> [0,1] }] })` injects raters
("multi-model" = pluggable functions); default is the deterministic
`heuristic-v1`. A rater that throws or returns out-of-range values fails closed.
`critic` may be proposed by the author but never validates. `validate({ request,
result, validatorId, validatorRaters? })` is separate: it rejects
`validatorId === request.actorId`, replays the request, and optionally requires
verdict agreement under the validator's own raters.

`example.mjs` holds the worked example (an inspection rebuttal, derived by case
split, reverses "FB-7 safe to reopen" from accepted to rejected).

```sh
node --test scripts/kratt-prime.test.mjs tools/kratt-prime/engines/reasoning/*.test.mjs
```
