import { createHash, randomUUID, sign } from "node:crypto";
import { arch, platform } from "node:os";

export const FRAME_REPOSITORY_ID = "1408364881";
const id = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/;
const sha = /^[a-f0-9]{40}$/;
const hex = /^[a-f0-9]{64}$/;
const digest = /^sha256:[a-f0-9]{64}$/;
const own = (record, names) =>
  record !== null &&
  typeof record === "object" &&
  Object.getPrototypeOf(record) === Object.prototype &&
  Reflect.ownKeys(record).length === names.length &&
  names.every((name) => {
    const field = Object.getOwnPropertyDescriptor(record, name);
    return field?.enumerable === true && Object.hasOwn(field, "value");
  });
const matches = (regex, value) => typeof value === "string" && regex.test(value);
const time = (n) => Number.isSafeInteger(n) && n >= 0 && n <= 9999999999999;
// This producer only writes the fixed JSON-value schemas below. Keep the
// domain and sorted-key encoding compatible with KRATT's sovereign CIA verifier.
function canonical(value) {
  if (value !== null && typeof value === "object")
    return "{" + Object.keys(value)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + canonical(value[key]))
      .join(",") + "}";
  return JSON.stringify(value);
}
const wrap = (kind, body) => ({ domain: "sovereign-cia/v1", kind, body });
const hash = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
function signed(kind, body, key) {
  return {
    body,
    signature: sign(null, Buffer.from(canonical(wrap(kind, body))), key).toString("base64url"),
  };
}

/** Host-only composition. The request is accepted from an admitted local
 * orchestrator, not from public HTTP, a tenant header or arbitrary wire JSON. */
export function createFrameIdentity(config, key, clock = Date.now, assignedRuntimeId = randomUUID()) {
  const fields = [
    "repositoryId", "sourceSha", "tenant", "keyId", "destination", "destinationSha",
    "certificateFingerprint", "manifestDigest", "trustRevision", "minimumTrustRevision",
    "notBefore", "notAfter", "revoked",
  ];
  if (
    !own(config, fields) ||
    !matches(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, assignedRuntimeId) ||
    config.repositoryId !== FRAME_REPOSITORY_ID ||
    !matches(sha, config.sourceSha) ||
    !matches(sha, config.destinationSha) ||
    !matches(id, config.tenant) ||
    !matches(id, config.keyId) ||
    !["kratt-prime", "goliath-os"].includes(config.destination) ||
    !matches(digest, config.certificateFingerprint) ||
    !matches(digest, config.manifestDigest) ||
    !Number.isSafeInteger(config.trustRevision) ||
    !Number.isSafeInteger(config.minimumTrustRevision) ||
    config.minimumTrustRevision < 1 ||
    config.trustRevision < config.minimumTrustRevision ||
    !time(config.notBefore) ||
    !time(config.notAfter) ||
    config.notBefore >= config.notAfter ||
    config.revoked !== false ||
    key?.type !== "private" ||
    key.asymmetricKeyType !== "ed25519"
  ) throw Error("FRAME_IDENTITY_CONFIGURATION_DENIED");

  const pin = Object.freeze({ ...config });
  const runtimeId = assignedRuntimeId;
  return Object.freeze({
    attest(request) {
      if (!own(request, ["challenge", "expiresAt"]) ||
          !matches(hex, request.challenge) || !time(request.expiresAt)) {
        throw Error("FRAME_CHALLENGE_INVALID");
      }
      const now = clock();
      const expiresAt = Math.min(request.expiresAt, pin.notAfter, now + 60_000);
      if (!time(now) || now < pin.notBefore || now >= expiresAt ||
          request.expiresAt - now > 60_000) throw Error("FRAME_CHALLENGE_WINDOW");
      const hello = {
        version: "sovereign-uip/v1", versions: "1", source: "frame-9", sourceSha: pin.sourceSha,
        destination: pin.destination, destinationSha: pin.destinationSha, tenant: pin.tenant,
        keyId: pin.keyId, issuedAt: now, expiresAt, challenge: request.challenge,
        capabilities: "diagnostics.read,health.read",
      };
      const uip = canonical(wrap("uip-wire", signed("uip-hello", hello, key)));
      const descriptor = {
        version: "frame-native-identity/v1", component: hello.source, provider: "github",
        repositoryId: pin.repositoryId, sourceSha: hello.sourceSha, runtimeId,
        certificateFingerprint: pin.certificateFingerprint, manifestDigest: pin.manifestDigest,
        trustRevision: pin.trustRevision, tenant: hello.tenant, keyId: hello.keyId,
        audience: hello.destination, audienceSha: hello.destinationSha, challenge: hello.challenge,
        issuedAt: now, expiresAt, uipDigest: hash(uip), platform: platform(), architecture: arch(),
        executionAdmission: "DENY",
      };
      return { uip, descriptor: signed("frame-native-descriptor", descriptor, key) };
    },
  });
}
