# KRATT_PRIME evidence engine (BUILD-25K L08)

Offline library. Inactive this wave: `operational` is always `false`, and the engine can judge
evidence but cannot activate, deploy or enable anything.

`run(request, context?)` follows `kratt-engine/v1` (`requestId`, `engine: 'evidence'`, `input`,
`budget { computeUnits, deadlineMs, seed }`, optional `actorId`, `humanApproved`). It never throws.

| `input.mode` | Fields | Does |
| --- | --- | --- |
| `seal` | `items`, `citations`, `scientific` | builds a bundle, verifies it, checks the matrix, attests |
| `verify` | `bundle` | verifies a sealed bundle, checks the matrix, attests |

Status: `ok` only when the bundle verifies **and** the scientific matrix is complete.
Incomplete matrix => `reject`. Budget exhausted => `reject` (citations empty on reject).
Malformed, hostile, wrong-engine or tampered input => `fail_closed`.

## Modules
- `bundle.mjs` canonical SHA-256 digests per item/citation/scientific section, sealed into a
  genesis-anchored receipt chain. `verifyBundle()` fails closed on unknown kinds or fields, missing
  provenance, dangling citations, digest mismatch, dropped/reordered/forged receipts, bad root.
- `matrix.mjs` required fields from `contract.json` `scientific_output`: citations, provenance,
  uncertainty (quantified, not `none`), reproducibility (method, seed, steps), independent criticism
  (at least one critic who is neither the actor nor an evidence collector).
- `attestation.mjs` records are `UNSIGNED` by default and an unsigned record never verifies. A
  signature (`SIGNED_EPHEMERAL_TEST`, Ed25519) is produced only with an injected
  `{ ephemeral: true, privateKey, publicKey }` KeyObject pair passed as `context.attestationKey`.
  Invalid keys fail closed. No key material is stored in this repository; tests generate keys in-process.
- `budget.mjs` logical tick meter; `deadlineMs` converts to units, so nothing depends on wall-clock time.
- `safe.mjs` hostile-input sanitizer (cycles, accessors, proxies, symbols, non-finite numbers, size limits).
- `api.mjs` local copy of the frozen BUILD-25K helpers plus `deepFreeze`.

No network, filesystem, `process.env` or child processes.

```
node --test scripts/kratt-prime.test.mjs tools/kratt-prime/engines/evidence/**/*.test.mjs
```
