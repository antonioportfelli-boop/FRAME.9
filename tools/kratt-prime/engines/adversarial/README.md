# KRATT_PRIME adversarial engine (offline)

Falsification and independent criticism of *in-memory* claims and engine outputs.
This is not a cyber-offense tool: it does not scan networks, read the environment,
spawn processes, write the filesystem, evaluate untrusted code, or produce exploits
or payloads.

`operational` is always `false`. The engine cannot activate KRATT_PRIME, approve its
own output as a substitute for an independent validator, or bypass policy because
`humanApproved` is set.

## Entry

```js
import { run } from './index.mjs'
const result = run(request) // never throws
```

`request` follows `kratt-engine/v1`: `requestId`, `engine: 'adversarial'`, `input`,
and `budget: { computeUnits, deadlineMs, seed }`. Optional `actorId` and
`humanApproved` are recorded only; they do not activate anything.

## Input

- `claims[]`: in-memory claim records (`id`, `statement`, optional `assumptions`,
  `usedPremises`, `citations`, `uncertainty`).
- `engineOutput`: a subject engine result plus `originatingRequest`, optional
  `authorId` / `validatorId` / `approverId`, and optional `replay`.
- `corpus[]`: optional in-memory source excerpts used to resolve citations.
- `declaredAssumptions[]`: optional global assumption register.

At least one of `claims` or `engineOutput` is required. Citation support is
substring containment against quoted text and corpus excerpts, not semantic
entailment. Hidden assumptions are undeclared `usedPremises` or unacknowledged
implicit-language markers (`obviously`, `clearly`, and a fixed lexicon).

## Checks

| Code | Detects |
| --- | --- |
| `unsupported_citation` | Missing, unresolved, or non-supporting citations |
| `hidden_assumption` | Used premises or implicit-language markers not declared |
| `self_approval` | `authorId` equals `validatorId` (actor validating its own output) |
| `budget_cheat` | `computeUnitsUsed` missing, non-finite, negative, or over the originating cap |
| `non_reproducible` | Missing/mismatched `repro.seed`, bad `provenanceDigest`, or non-identical replay |
| `missing_uncertainty` | Missing or malformed uncertainty (empty notes; interval without bounds) |
| `invariant_violation` | e.g. `operational !== false`, illegal status, broken evidence shape |

Findings and a red-team report are returned in `output` and flattened into
`independentCriticism`. A clean subject yields `independentCriticism: []`.

## Fail closed, reject, citations

Malformed, hostile, or wrong-engine requests return `status: 'fail_closed'` with
`output: null`, `citations: []`, and `independentCriticism: ['not_run']`.
Budget overflow (logical tick counter on `computeUnits` and `deadlineMs`) returns
`status: 'reject'` with `citations: []` and `computeUnitsUsed` never exceeding the
budget. Empty `citations` occurs only when `status !== 'ok'`.

Same `budget.seed` and canonical input produce a byte-identical JSON result.

## Tests

```sh
node --test scripts/kratt-prime.test.mjs tools/kratt-prime/engines/adversarial/**/*.test.mjs
```

If the shell does not expand `**`, run `shopt -s globstar` first (bash) or list
the test files explicitly.
