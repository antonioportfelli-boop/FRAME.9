import { createHash, sign, verify } from 'node:crypto';

export const FRAME_SOURCE_GENOME_SCHEMA = 'frame-source-genome-observation/v1';
export const FRAME_SOURCE_REPOSITORY_ID = '1408364881';
export const FRAME_SOURCE_REPOSITORY_NAME = 'antonioportfelli-boop/FRAME.9';
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const SHA256 = /^[a-f0-9]{64}$/;
const fail = code => { throw new TypeError(code); };
const isRecord = value => value !== null && typeof value === 'object' &&
  !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const exact = (value, fields) => isRecord(value) &&
  Reflect.ownKeys(value).length === fields.length &&
  fields.every(field => {
    const descriptor = Object.getOwnPropertyDescriptor(value, field);
    return descriptor?.enumerable === true && Object.hasOwn(descriptor, 'value');
  }) &&
  Reflect.ownKeys(value).every(field => typeof field === 'string' && fields.includes(field));
const validTime = value => Number.isSafeInteger(value) && value >= 0 && value <= 9999999999999;
const canonical = value => {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (!isRecord(value)) fail('FRAME_SOURCE_CANONICAL_VALUE_INVALID');
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
};
const sha256 = value => createHash('sha256').update(value).digest('hex');
const PIN_FIELDS = ['provider','repositoryId','fullName','commitSha','treeSha','manifestSha256'];
const WORKSPACE_FIELDS = [...PIN_FIELDS,'clean'];

function validPin(pin) {
  return exact(pin, PIN_FIELDS) &&
    pin.provider === 'github' &&
    pin.repositoryId === FRAME_SOURCE_REPOSITORY_ID &&
    pin.fullName === FRAME_SOURCE_REPOSITORY_NAME &&
    SHA.test(pin.commitSha) && SHA.test(pin.treeSha) &&
    SHA256.test(pin.manifestSha256);
}

function validKey(key, type) {
  return key?.type === type && key.asymmetricKeyType === 'ed25519';
}

function bodyDigest(body) {
  const unsigned = Object.fromEntries(Object.entries(body).filter(([field]) => field !== 'evidenceDigest'));
  return sha256(canonical(unsigned));
}

/**
 * Host-only observer. The supervisor supplies an independently admitted source pin,
 * an authoritative local Git/worktree reader and an Ed25519 signing key.
 * This module performs no network reads, no Git mutation, no runtime activation and no
 * code execution. It signs only when the actual local workspace tuple matches the pin.
 */
export function createFrameSourceGenomeObserver({
  expectedPin,
  readWorkspaceIdentity,
  privateKey,
  clock = Date.now,
} = {}) {
  if (!validPin(expectedPin)) fail('FRAME_SOURCE_PIN_INVALID');
  if (typeof readWorkspaceIdentity !== 'function') fail('FRAME_SOURCE_WORKSPACE_READER_REQUIRED');
  if (!validKey(privateKey, 'private')) fail('FRAME_SOURCE_SIGNING_KEY_INVALID');
  if (typeof clock !== 'function') fail('FRAME_SOURCE_CLOCK_INVALID');

  const pin = Object.freeze({ ...expectedPin });
  return Object.freeze({
    async attest() {
      let observed;
      try { observed = await readWorkspaceIdentity(); }
      catch { fail('FRAME_SOURCE_WORKSPACE_READ_FAILED'); }
      if (!exact(observed, WORKSPACE_FIELDS) ||
          observed.clean !== true ||
          observed.provider !== pin.provider ||
          observed.repositoryId !== pin.repositoryId ||
          observed.fullName !== pin.fullName ||
          observed.commitSha !== pin.commitSha ||
          observed.treeSha !== pin.treeSha ||
          observed.manifestSha256 !== pin.manifestSha256) {
        fail('FRAME_SOURCE_WORKSPACE_PIN_MISMATCH');
      }
      const observedAt = clock();
      if (!validTime(observedAt)) fail('FRAME_SOURCE_OBSERVATION_TIME_INVALID');
      const unsigned = {
        schema: FRAME_SOURCE_GENOME_SCHEMA,
        component: 'FRAME.9',
        observationType: 'LOCAL_SOURCE_GENOME_MATCH',
        provider: pin.provider,
        repositoryId: pin.repositoryId,
        fullName: pin.fullName,
        commitSha: pin.commitSha,
        treeSha: pin.treeSha,
        manifestSha256: pin.manifestSha256,
        observedAt,
        workspaceClean: true,
        runtimeAuthority: 'NONE',
        dispatchAllowed: false,
        executionAllowed: false,
        settlementAllowed: false,
        productionAdmission: 'DENY',
      };
      const body = Object.freeze({
        ...unsigned,
        evidenceDigest: bodyDigest(unsigned),
      });
      const signature = sign(null, Buffer.from(canonical(body)), privateKey).toString('base64url');
      return Object.freeze({ body, signature });
    },
  });
}

/** Independent verifier. The expected pin must come from the trusted registry, not the statement. */
export function verifyFrameSourceGenomeObservation({
  observation,
  expectedPin,
  publicKey,
  now = Date.now(),
  maxAgeMs = 60_000,
} = {}) {
  const errors = [];
  if (!validPin(expectedPin)) errors.push('FRAME_SOURCE_EXPECTED_PIN_INVALID');
  if (!validKey(publicKey, 'public')) errors.push('FRAME_SOURCE_VERIFICATION_KEY_INVALID');
  if (!exact(observation, ['body','signature']) || !exact(observation.body, [
    'schema','component','observationType','provider','repositoryId','fullName',
    'commitSha','treeSha','manifestSha256','observedAt','workspaceClean',
    'runtimeAuthority','dispatchAllowed','executionAllowed','settlementAllowed',
    'productionAdmission','evidenceDigest',
  ])) {
    errors.push('FRAME_SOURCE_OBSERVATION_SHAPE_INVALID');
    return Object.freeze({ valid: false, errors: Object.freeze(errors) });
  }
  const body = observation.body;
  if (body.schema !== FRAME_SOURCE_GENOME_SCHEMA ||
      body.component !== 'FRAME.9' ||
      body.observationType !== 'LOCAL_SOURCE_GENOME_MATCH' ||
      body.provider !== expectedPin.provider ||
      body.repositoryId !== expectedPin.repositoryId ||
      body.fullName !== expectedPin.fullName ||
      body.commitSha !== expectedPin.commitSha ||
      body.treeSha !== expectedPin.treeSha ||
      body.manifestSha256 !== expectedPin.manifestSha256 ||
      body.workspaceClean !== true) errors.push('FRAME_SOURCE_PIN_MISMATCH');
  if (body.runtimeAuthority !== 'NONE' ||
      body.dispatchAllowed !== false || body.executionAllowed !== false ||
      body.settlementAllowed !== false || body.productionAdmission !== 'DENY')
    errors.push('FRAME_SOURCE_AUTHORITY_BOUNDARY_INVALID');
  if (!validTime(body.observedAt) || !validTime(now) ||
      !Number.isSafeInteger(maxAgeMs) || maxAgeMs < 0 ||
      body.observedAt > now || now - body.observedAt > maxAgeMs)
    errors.push('FRAME_SOURCE_OBSERVATION_STALE');
  if (!SHA256.test(body.evidenceDigest ?? '') ||
      body.evidenceDigest !== bodyDigest(body))
    errors.push('FRAME_SOURCE_EVIDENCE_DIGEST_INVALID');
  if (typeof observation.signature !== 'string' ||
      !/^[A-Za-z0-9_-]+$/.test(observation.signature)) {
    errors.push('FRAME_SOURCE_SIGNATURE_INVALID');
  } else if (validKey(publicKey, 'public')) {
    let verified = false;
    try {
      verified = verify(null, Buffer.from(canonical(body)), publicKey,
        Buffer.from(observation.signature, 'base64url'));
    } catch { verified = false; }
    if (!verified) errors.push('FRAME_SOURCE_SIGNATURE_INVALID');
  }
  return Object.freeze({
    valid: errors.length === 0,
    errors: Object.freeze(errors),
    evidenceDigest: body.evidenceDigest,
    observedAt: body.observedAt,
    authority: Object.freeze({
      runtimeAuthority: body.runtimeAuthority,
      dispatchAllowed: body.dispatchAllowed,
      executionAllowed: body.executionAllowed,
      settlementAllowed: body.settlementAllowed,
      productionAdmission: body.productionAdmission,
    }),
  });
}
