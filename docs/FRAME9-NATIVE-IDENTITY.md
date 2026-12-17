# FRAME.9 native identity, FTC-09

This is an opt-in local supervisor adapter. It does not change the existing
TanStack routes, Better Auth, persistence, host collector, or deployment.
There is no HTTP listener and no execution admission. Do not expose stdio to
untrusted clients or use this adapter as an authority issuer.

The supervisor supplies two local paths: trusted JSON configuration and an
Ed25519 PKCS#8 private key. On POSIX the key file must have no group or other
permissions. On Windows use a supervisor-only ACL; the adapter cannot prove it.
Set sourceSha to the exact deployed revision verified by the existing source
admission system. Certificate fingerprint, manifest digest, tenant, key
validity, revocation and registry revision must come from authenticated host
configuration, never from the challenge input. The supervisor must durably
pin minimumTrustRevision and apply current revocations before invoking this
process; this adapter is not a certificate authority or a trust registry.

Input: exactly one canonical JSON object on stdin, no trailing newline:
{"challenge":"<64 lowercase hex characters>","expiresAt":<epoch milliseconds>}

Output: one JSON response containing a UIP v1 hello and a CIA-domain Ed25519
statement of kind frame-native-descriptor. The descriptor binds the hello's
SHA-256 digest, destination, source, runtime instance, challenge, key, tenant,
registry revision and host certificate fingerprint. The verifier must check
the descriptor's signature and pin its fields against independent host
inputs, including the actual peer certificate when carried over mTLS; a
signed certificate fingerprint alone does not prove possession. Use the
existing KRATT UIP consumer with one authoritative journal for challenge
consumption; do not treat a replay or unknown store outcome as admission.

Run the cross-check against verified FRAME and KRATT checkouts:
```shell
FTC_FRAME_CHECKOUT="$PWD" FTC_KRATT_CHECKOUT=/path/to/KRATT-PRIME \
  node --test scripts/verify-native-federation.mjs
```
It starts FRAME as a separate process, uses ephemeral keys, checks the
independent KRATT UIP/CIA consumer and verifies replay denial after reopening
the real PrimeStore journal. The acceptance harness also uses OpenSSL and the
existing P0.6 transport on loopback with a disposable CA and a pinned peer leaf.
This proves sandbox transport, not external GOLIATH/CERBERUS/TÖEPÄRA integration.

For supervisor-bound federation, append a UUIDv4 runtime instance ID after
the key path. Generate it in the trusted supervisor before launch, pin it
independently at the verifier, and never reuse it across restarts. When
omitted, FRAME generates its own UUID for local discovery.
