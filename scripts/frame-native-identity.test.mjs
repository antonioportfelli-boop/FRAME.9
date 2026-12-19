import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { createFrameIdentity, FRAME_REPOSITORY_ID } from "../tools/nx-bridge/runtime/frame-native-identity.mjs";

const config = {
  repositoryId: FRAME_REPOSITORY_ID, sourceSha: "a".repeat(40), tenant: "sandbox-a",
  keyId: "test", destination: "kratt-prime", destinationSha: "b".repeat(40),
  certificateFingerprint: "sha256:" + "c".repeat(64), manifestDigest: "sha256:" + "d".repeat(64),
  trustRevision: 2, minimumTrustRevision: 2, notBefore: 10, notAfter: 90, revoked: false,
};
const { privateKey } = generateKeyPairSync("ed25519");
const request = { challenge: "e".repeat(64), expiresAt: 100 };
test("FRAME attestation clips expiry at host key validity and always denies dispatch", () => {
  const identity = createFrameIdentity(config, privateKey, () => 50);
  const result = identity.attest(request);
  assert.equal(result.descriptor.body.expiresAt, 90);
  assert.equal(result.descriptor.body.executionAdmission, "DENY");
  assert.equal(result.descriptor.body.repositoryId, FRAME_REPOSITORY_ID);
  assert.equal(result.descriptor.body.challenge, request.challenge);
});
test("Runtime pins are copied and one runtime identity is stable across challenges", () => {
  const host = { ...config };
  const identity = createFrameIdentity(host, privateKey, () => 50);
  host.tenant = "other-tenant";
  const first = identity.attest(request).descriptor.body;
  const second = identity.attest({ ...request, challenge: "f".repeat(64) }).descriptor.body;
  assert.equal(second.tenant, "sandbox-a");
  assert.equal(first.runtimeId, second.runtimeId);
  assert.notEqual(first.uipDigest, second.uipDigest);
});
test("Unknown claims, expired challenges and invalid host revisions fail closed", () => {
  const identity = createFrameIdentity(config, privateKey, () => 50);
  for (const r of [{...request, sourceSha: config.sourceSha}, {...request, expiresAt: 50}, {...request, expiresAt: 60051}])
    assert.throws(() => identity.attest(r), /FRAME_CHALLENGE/);
  for (const c of [{...config, repositoryId:"1"}, {...config, trustRevision:1}, {...config, revoked:true}])
    assert.throws(() => createFrameIdentity(c, privateKey), /CONFIGURATION_DENIED/);
});
