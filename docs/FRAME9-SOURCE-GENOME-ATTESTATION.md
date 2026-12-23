# FRAME.9 Source Genome Host Attestation — V20.8

This opt-in host-only module signs an observation that the local FRAME.9 checkout matches an independently supplied source pin.

The supervisor provides:
- the provider-scoped FRAME.9 repository identity;
- exact commit SHA, tree SHA and source-manifest SHA-256 from the trusted source registry;
- a local workspace reader that reports the actual provider identity, commit, tree, manifest digest and cleanliness;
- an Ed25519 private key held only by the trusted local supervisor.

The observer compares every field and refuses to sign when the checkout is dirty or mismatched. It performs no network access, Git mutation, deployment, code execution, dispatch or settlement.

The signed statement is evidence only. It fixes:
- runtimeAuthority = NONE
- dispatchAllowed = false
- executionAllowed = false
- settlementAllowed = false
- productionAdmission = DENY

The verifier must use an independently pinned public key and expected source tuple. A signature is not a substitute for repository access control, source admission or proof of a remote checkout. It proves only that the trusted host observer signed the supplied local-workspace measurement.

Run the unit tests through the existing Node test entry point:
```sh
node --test scripts/frame-source-genome-observer.test.mjs
```
