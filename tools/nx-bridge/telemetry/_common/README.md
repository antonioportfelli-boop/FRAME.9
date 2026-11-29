# Frozen BUILD-NX kernels (lane-local copy)

These modules are copies of `/workspace/command/build-nx/shared/*.mjs` at wave start.
They are vendored here so this lane does not import another lane's path.

- `apiVersion`: `nx-integration/v1`
- `operational`: always `false`
- No network except through an injected transport (never from tests)
- Token resolver may see a raw secret; callers and logs receive only `present` + a 12-hex fingerprint
- Public functions return a frozen envelope and must not throw

Do not edit the command-tree originals from this lane. Do not hoist these files
outside `tools/nx-bridge/telemetry/**`.
