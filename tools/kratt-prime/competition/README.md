# KRATT_PRIME competition harness (offline, fixture engines only)

`runCompetition({ profiles, budgetPerProfile, cases, seed, engines, validator?, judge? })`
in `harness.mjs` implements the MEGALITHIC-v1.0 competition rules offline. It is inert:
every result carries `operational: false` and `implemented: false`, and
`contract.json` `competition.implemented` stays `false`. Live competition isn't implemented.

- `profiles.mjs`: `musk_first_principles` (high-precision cost-floor analysis),
  `bezos_customer_scale` (maximum demand-simulation trials, reliability-weighted) and
  `kratt_hybrid` (split budget, adversarial veto, net-margin scoring).
- `fixtures/engines.mjs`: deterministic `kratt-engine/v1` stubs (`mathematical`, `simulation`,
  `adversarial`, `evidence`). These are not the L02–L08 engines.
- `fixtures/cases.mjs`: public candidates for competitors; hidden realized outcomes for the judge only.
- `judge.mjs`: blind judge. It gets opaque, seeded-shuffled entry ids and answers, with no profile ids.
- `validator.mjs`: independent validator. It recomputes provenance, binds evidence to metered
  engine calls and checks spend.

Rules: equal per-case compute cap (unequal maps rejected, overspend refused by the meter);
blind evaluation; validator must be distinct from every competitor; same seed gives the same digest
(`replayCompetition`); `ok` without evidence is disqualified. Bad input fails closed instead of throwing.

```sh
node --test scripts/kratt-prime.test.mjs tools/kratt-prime/competition/**/*.test.mjs
```
