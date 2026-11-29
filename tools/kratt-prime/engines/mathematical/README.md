# KRATT_PRIME mathematical engine (offline, inert)

`run(request)` from `index.mjs` implements `kratt-engine/v1` (see BUILD-25K ENGINE-API).
It never throws, always returns `operational: false`, and is a pure function of
the request: no clock, randomness, network, env, child processes or filesystem.
`api.mjs` is a verbatim local copy of the frozen shared helpers.

## Operations (`input.op`)
| op | input | output |
|---|---|---|
| `evaluate` | `expression` (string) **or** `ast` (JSON AST), optional `vars: {name: value \| {value, unit?, plusMinus?}}` | exact rational `value`, or an interval (`lo`, `hi`, `midpoint`, `radius`) when any var has `plusMinus`; canonical `unit` |
| `stats` | `values` (1..10000 numbers or rational strings), optional `unit` | count, sum, mean, median, min, max, population and sample variance, std devs |
| `linear_solve` | square `A` (n ≤ 12) and `b` | exact `x`, determinant, residual `A·x − b` |

Numbers may be JSON numbers (read through their shortest decimal form, so `0.1`
is exactly 1/10) or strings such as `"1/3"`, `"-2.50"`, `"3e-2"`.

## Semantics and documented choices
- **Exact rationals** (`rational.mjs`): BigInt numerator/denominator, always
  reduced. `1/3 + 1/3 + 1/3 = 1`. Numerator/denominator above 4096 bits ⇒
  `math:overflow`. `decimal` fields are display-only, truncated toward zero.
- **Expressions** (`expr.mjs`): hand-written tokenizer + recursive-descent parser
  (no `eval`). `^` is right-associative and binds tighter than unary minus
  (`-2^2 = -4`). Exponents must be exact integers. Division by zero ⇒
  `math:div_by_zero`; `0^0` ⇒ `math:indeterminate`.
- **Units** (`units.mjs`): each symbol is its own dimension; no conversions, so
  `m + s` and `m + km` both fail closed with `math:unit_mismatch`. `*`, `/`, `^`
  combine units; exponents must be dimensionless.
- **Intervals** (`interval.mjs`): rigorous worst-case enclosures with exact
  endpoints; `(2±0.1) + (3±0.2) = [4.7, 5.3]`. Each variable occurrence is
  independent (dependency effect: `x − x` over `[1,2]` is `[−1,1]`). Dividing by
  an interval containing 0 fails closed.
- **Statistics** (`stats.mjs`): population variance divides by `n`; sample
  variance divides by `n − 1` (Bessel) and is `null` for `n = 1`. Std devs are
  exact when possible, otherwise certified brackets of width 1e-12.
- **Linear systems** (`linear.mjs`): Gauss–Jordan over exact rationals. The
  residual is recomputed from the original `A`, `b` and must be exactly zero,
  else `math:residual_check_failed`. Singular ⇒ `math:singular_matrix`.

## Result statuses
- `ok`: output plus evidence (statements, input/output sha256 digests and
  artifacts), uncertainty, citations (method + in-tree implementation that
  produced the number; this engine computes rather than retrieves),
  `provenanceDigest`, `repro.seed`, `independentCriticism: ['not_run']`.
- `fail_closed` (`reason` = `input:*`, `math:*`, `internal:*`): malformed,
  hostile (cycles, getters, proxies, `__proto__`, non-plain objects) or
  wrong-engine requests, and math errors. `output: null`, no citations.
- `reject` (`budget:*`): logical budget exhausted. Every operation charges
  ticks (1 tick = 1 compute unit; 100 ticks = 1 logical ms against
  `deadlineMs`). `computeUnitsUsed` is the partial amount, never above the
  limit. No wall clock is read, so results are reproducible.

The seed is echoed in `repro` and bound into `provenanceDigest`; the engine
draws no randomness, so identical requests give byte-identical results.

Tests: `node --test tools/kratt-prime/engines/mathematical/**/*.test.mjs`
