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
