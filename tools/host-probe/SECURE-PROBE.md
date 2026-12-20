# FRAME.9 Secure Host Capability Manifest v1

The secure probe complements the existing `frame9_host_probe.py` with a
versioned host-capability contract. It reports only bounded, aggregate capability
facts; it does not identify hardware or authorize remote execution.

## Run

```sh
python3 tools/host-probe/frame9_secure_probe.py --host-id supervisor-assigned-node-01
python3 -m unittest discover -s tools/host-probe -p 'test_*.py' -v
```

The host ID must be assigned by an authenticated supervisor. It is not derived
from serial numbers, MAC/IP addresses, hostname, CPU model, or device model.
Node.js version is intentionally marked not probed because the probe does not
run subprocesses. Missing resource information remains null / NOT_PROBED.

The manifest always has `verification_state=UNVERIFIED`,
`authority=NONE` and `execution_started=false`. It has no network
client, listener, filesystem mutation, privilege escalation, or secret access.

This contract is an observation envelope, not host attestation, workload
enrollment, mTLS proof, execution admission, or a production readiness claim.
The existing W03 supervisor path must independently authenticate the
source, bind the host packet to a fresh challenge and verify current trust
before any downstream processing.

## Validation boundary

`validate_manifest` checks the decoded v1 structure, including nested fields.
It rejects extra fields, non-boolean safety flags, unknown probe versions,
invalid UTC millisecond timestamps, non-integer counts, inconsistent memory
values and unsorted, repeated or inconsistent capabilities. An accessible
memory interface may still yield null measurements. Absence of that interface
requires both measurements to be null.

Validation makes no clock freshness or identity decision. The consumer must
bound the original bytes, reject ambiguous JSON before decoding loses
duplicate fields, compare the assigned ID with its own supervisor context,
check freshness and apply any tighter downstream limits. Do not log the
raw manifest. The CLI continues to emit one compact, sorted JSON line.

## Reproducible Linux review package

On Linux with Python 3.11 or newer, run the following from the repository root.
Choose a new output path and a supervisor-assigned opaque ID. The example uses
a disposable test ID.

```sh
python3 -I -B -S tools/host-probe/build_probe.py /tmp/frame9-probe.pyz
sha256sum /tmp/frame9-probe.pyz
python3 -I -B -S /tmp/frame9-probe.pyz --host-id test-only-slot
```

The builder uses the standard library, refuses to overwrite an existing
file and prints the SHA-256 of the completed zipapp. On a local filesystem
supporting hard links, it flushes a private sibling file before making the
final name visible, without overwriting or following an existing final name.
An interrupted build can leave a private .frame9-build-* temporary file;
discard it after confirming the build has stopped and run the builder again
if the final path is absent. This does not promise host power-loss recovery.
The archive contains
only the reviewed Python entry point and the repository MIT license, in a
fixed order with fixed timestamps and modes. The input pins refer to
the probe and license from commit `69bc8d44dc236ebc5bf361a0f0d8f96866f6a543`.
Review any input change before updating those pins. A checkout that rewrites
line endings will fail the input check.

CI checks the PR head, runs the packaged CLI in isolation, builds twice
and compares the bytes. Its temporary review artifact contains the zipapp
and SHA256SUMS. Check the inner file digest against a separately reviewed
build before use. The outer GitHub artifact ZIP has its own digest.
These checks do not sign a release or enroll a host. Do not retain raw
probe output in build logs.
