import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import {
  createFrameSourceGenomeObserver,
  verifyFrameSourceGenomeObservation,
  FRAME_SOURCE_GENOME_SCHEMA,
} from '../tools/nx-bridge/runtime/frame-source-genome-observer.mjs';

const pin = Object.freeze({
  provider: 'github',
  repositoryId: '1408364881',
  fullName: 'antonioportfelli-boop/FRAME.9',
  commitSha: '0c0b08211bcb992de39fb378e06d92e757ed6a83',
  treeSha: '15160e30902eef6252098656573179c301eaebd7',
  manifestSha256: 'a'.repeat(64),
});
const workspace = () => ({ ...pin, clean: true });
const keys = generateKeyPairSync('ed25519');
const now = 1797988000000;

test('FRAME.9 signs an exact local source tuple without granting runtime authority', async () => {
  const observer = createFrameSourceGenomeObserver({
    expectedPin: pin,
    readWorkspaceIdentity: async () => workspace(),
    privateKey: keys.privateKey,
    clock: () => now,
  });
  const observation = await observer.attest();
  assert.equal(observation.body.schema, FRAME_SOURCE_GENOME_SCHEMA);
  assert.equal(observation.body.commitSha, pin.commitSha);
  assert.equal(observation.body.treeSha, pin.treeSha);
  assert.equal(observation.body.runtimeAuthority, 'NONE');
  assert.equal(observation.body.dispatchAllowed, false);
  assert.equal(observation.body.executionAllowed, false);
  assert.equal(observation.body.settlementAllowed, false);
  assert.equal(observation.body.productionAdmission, 'DENY');
  const verified = verifyFrameSourceGenomeObservation({
    observation, expectedPin: pin, publicKey: keys.publicKey, now,
  });
  assert.equal(verified.valid, true, verified.errors.join('; '));
});

test('observer fails closed on dirty worktree or any source tuple mismatch', async () => {
  for (const observed of [
    { ...workspace(), clean: false },
    { ...workspace(), commitSha: 'b'.repeat(40) },
    { ...workspace(), treeSha: 'c'.repeat(40) },
    { ...workspace(), manifestSha256: 'd'.repeat(64) },
    { ...workspace(), repositoryId: '1440426380' },
  ]) {
    const observer = createFrameSourceGenomeObserver({
      expectedPin: pin, readWorkspaceIdentity: async () => observed,
      privateKey: keys.privateKey, clock: () => now,
    });
    await assert.rejects(() => observer.attest(), /FRAME_SOURCE_WORKSPACE_PIN_MISMATCH/);
  }
});

test('observer rejects invalid pin, missing workspace reader and non-Ed25519 signing key', () => {
  assert.throws(() => createFrameSourceGenomeObserver({
    expectedPin: { ...pin, treeSha: 'invalid' },
    readWorkspaceIdentity: async () => workspace(), privateKey: keys.privateKey,
  }), /FRAME_SOURCE_PIN_INVALID/);
  assert.throws(() => createFrameSourceGenomeObserver({
    expectedPin: pin, privateKey: keys.privateKey,
  }), /FRAME_SOURCE_WORKSPACE_READER_REQUIRED/);
  assert.throws(() => createFrameSourceGenomeObserver({
    expectedPin: pin, readWorkspaceIdentity: async () => workspace(),
    privateKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey,
  }), /FRAME_SOURCE_SIGNING_KEY_INVALID/);
});

test('verifier rejects wrong pin, tampering, stale observations and wrong public keys', async () => {
  const observer = createFrameSourceGenomeObserver({
    expectedPin: pin, readWorkspaceIdentity: async () => workspace(),
    privateKey: keys.privateKey, clock: () => now,
  });
  const observation = await observer.attest();
  const wrongPin = { ...pin, treeSha: 'b'.repeat(40) };
  assert.equal(verifyFrameSourceGenomeObservation({
    observation, expectedPin: wrongPin, publicKey: keys.publicKey, now,
  }).valid, false);
  const tampered = { ...observation, body: { ...observation.body, commitSha: 'f'.repeat(40) } };
  assert.equal(verifyFrameSourceGenomeObservation({
    observation: tampered, expectedPin: pin, publicKey: keys.publicKey, now,
  }).valid, false);
  assert.equal(verifyFrameSourceGenomeObservation({
    observation, expectedPin: pin, publicKey: keys.publicKey, now: now + 120_000,
  }).valid, false);
  const wrongKeys = generateKeyPairSync('ed25519');
  assert.equal(verifyFrameSourceGenomeObservation({
    observation, expectedPin: pin, publicKey: wrongKeys.publicKey, now,
  }).valid, false);
});

test('signed evidence cannot turn its provenance claims into dispatch or execution authority', async () => {
  const observer = createFrameSourceGenomeObserver({
    expectedPin: pin, readWorkspaceIdentity: async () => workspace(),
    privateKey: keys.privateKey, clock: () => now,
  });
  const observation = await observer.attest();
  const elevated = {
    ...observation,
    body: { ...observation.body, executionAllowed: true, productionAdmission: 'ALLOW' },
  };
  const result = verifyFrameSourceGenomeObservation({
    observation: elevated, expectedPin: pin, publicKey: keys.publicKey, now,
  });
  assert.equal(result.valid, false);
  assert.ok(result.errors.includes('FRAME_SOURCE_AUTHORITY_BOUNDARY_INVALID'));
});
