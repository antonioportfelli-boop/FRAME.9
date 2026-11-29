# KRATT_PRIME simulation engine (offline library, inactive)

Deterministic discrete-event simulation with replay, exposing `run(request)` per
`kratt-engine/v1`. `operational` is always `false`; nothing here is wired into
FRAME.9 runtime, reads env, touches the network, spawns processes or reads a clock.

- `rng.mjs`: sfc32 PRNG seeded from the first 16 bytes of `sha256(seed)`, 12 warm-up
  draws; unbiased `int(n)` by rejection sampling; JSON state for snapshots.
- `kernel.mjs`: binary-heap event queue ordered by `(time, priority, seq)`, integer
  logical clock, per-call tick budget, rolling sha256 trace digest,
  `snapshot()` / `Simulator.restore(model, snap)`.
- `models.mjs`: fixtures `bounded_queue` (single server, capacity K, drops on
  overflow) and `sir` (integer S/I/R jump chain), plus input validation.
- `engine.mjs`: `run(request)`; strict validation and hostile-input checks fail
  closed without throwing. One processed event = one compute unit = one logical
  ms, so the tick limit is `min(computeUnits, deadlineMs)`. Running out before the
  horizon gives `status: 'reject'` with partial `computeUnitsUsed` and no output.
- `api.mjs`: local copy of the frozen BUILD-25K engine helpers.

`independentCriticism` is `['not_run']`: the engine does not validate its own output.

```sh
node --test scripts/kratt-prime.test.mjs tools/kratt-prime/engines/simulation/**/*.test.mjs
```
