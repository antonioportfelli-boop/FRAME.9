/**
 * JSON export / import of a catalog version.
 *
 * Document shape (`nx-catalog/v1`):
 *   { format, apiVersion, operational: false, catalogVersion, snapshotId,
 *     surveyedAt, source, counts, recordsDigest,
 *     records: { repos, sites, models, bindings },
 *     versions?: [{ version, recordsDigest, snapshotId, surveyedAt }],
 *     documentDigest }
 *
 * `documentDigest` = sha256(canonicalize(document without documentDigest)).
 * `toJson()` is byte-stable: keys sorted at every level.
 */
import { NX_API_VERSION, canonicalize, containsSecretShape, sha256Hex } from '../_common/integration-api.mjs'
import { asArray, deepFreeze, isPlainObject, jsonClone, sortKeysDeep } from './util.mjs'
import { countRecords, recordsDigest } from './catalog-state.mjs'
import { SNAPSHOT_FORMAT, planSnapshot } from './snapshot.mjs'

export const EXPORT_FORMAT = 'nx-catalog/v1'
export const MAX_IMPORT_BYTES = 2 * 1024 * 1024

function withoutDigest(doc) {
  const { documentDigest: _omit, ...rest } = doc
  return rest
}

/** Builds the export document for `state`. `versions` is optional history metadata. */
export function exportCatalog(state, { catalogVersion = 1, versions } = {}) {
  const doc = {
    format: EXPORT_FORMAT,
    apiVersion: NX_API_VERSION,
    operational: false,
    catalogVersion: Number.isInteger(catalogVersion) && catalogVersion > 0 ? catalogVersion : 1,
    snapshotId: state?.snapshotId ?? '',
    surveyedAt: state?.surveyedAt ?? null,
    source: state?.source ?? '',
    counts: { ...countRecords(state) },
    recordsDigest: recordsDigest(state),
    records: {
      repos: jsonClone(asArray(state?.repos)),
      sites: jsonClone(asArray(state?.sites)),
      models: jsonClone(asArray(state?.models)),
      bindings: jsonClone(asArray(state?.bindings)),
    },
  }
  if (Array.isArray(versions)) {
    doc.versions = versions.map((v) => ({
      version: v.version,
      recordsDigest: v.recordsDigest,
      snapshotId: v.snapshotId,
      surveyedAt: v.surveyedAt,
    }))
  }
  doc.documentDigest = sha256Hex(canonicalize(withoutDigest(doc)))
  return deepFreeze(doc)
}

/** Byte-stable JSON. `pretty` uses 2-space indentation and a trailing newline. */
export function toJson(doc, { pretty = true } = {}) {
  const sorted = sortKeysDeep(jsonClone(doc))
  return pretty ? `${JSON.stringify(sorted, null, 2)}\n` : JSON.stringify(sorted)
}

function importResult(ok, reason, extra = {}) {
  return Object.freeze({
    ok,
    reason,
    state: extra.state ?? null,
    document: extra.document ?? null,
    errors: Object.freeze(asArray(extra.errors)),
  })
}

/**
 * Parses and verifies an export document (string or object).
 * Reasons: ok, malformed_input, unsupported_format, operational_denied,
 * digest_mismatch, invalid_snapshot (and the specific snapshot reasons).
 */
export function importCatalog(input) {
  let doc = input
  if (typeof input === 'string') {
    if (input.length > MAX_IMPORT_BYTES) return importResult(false, 'malformed_input', { errors: [{ field: '', code: 'too_large', message: 'document too large' }] })
    try {
      doc = JSON.parse(input)
    } catch {
      return importResult(false, 'malformed_input', { errors: [{ field: '', code: 'json', message: 'not valid JSON' }] })
    }
  }
  if (!isPlainObject(doc)) return importResult(false, 'malformed_input')
  if (doc.format !== EXPORT_FORMAT || doc.apiVersion !== NX_API_VERSION) return importResult(false, 'unsupported_format')
  if (doc.operational !== false) return importResult(false, 'operational_denied')
  if (containsSecretShape(doc)) {
    return importResult(false, 'malformed_input', { errors: [{ field: '', code: 'secret_shape', message: 'document contains a secret-shaped value' }] })
  }
  if (typeof doc.documentDigest !== 'string' || sha256Hex(canonicalize(withoutDigest(doc))) !== doc.documentDigest) {
    return importResult(false, 'digest_mismatch', { errors: [{ field: 'documentDigest', code: 'digest_mismatch', message: 'document digest does not match' }] })
  }
  if (!isPlainObject(doc.records)) return importResult(false, 'malformed_input')
  const strip = (records) => asArray(records).map((r) => (isPlainObject(r) ? { ...r } : r))
  const plan = planSnapshot(null, {
    format: SNAPSHOT_FORMAT,
    snapshotId: doc.snapshotId,
    surveyedAt: doc.surveyedAt,
    source: doc.source || 'import',
    repos: strip(doc.records.repos),
    sites: strip(doc.records.sites),
    models: strip(doc.records.models),
    bindings: strip(doc.records.bindings),
  })
  if (!plan.ok) return importResult(false, plan.reason, { errors: plan.errors })
  if (recordsDigest(plan.state) !== doc.recordsDigest) {
    return importResult(false, 'digest_mismatch', { errors: [{ field: 'recordsDigest', code: 'digest_mismatch', message: 'records are not in canonical form' }] })
  }
  return importResult(true, 'ok', { state: plan.state, document: deepFreeze(jsonClone(doc)) })
}

const TABLE_COLUMNS = Object.freeze({
  repo: [
    ['fullName', (r) => r.fullName],
    ['default', (r) => r.defaultBranch],
    ['work target', (r) => (r.workTarget ? `${r.workTarget.branch} @ ${r.workTarget.sha.slice(0, 7)}` : '—')],
    ['wave', (r) => r.wave],
    ['policy', (r) => r.targetPolicy],
  ],
  site: [
    ['name', (s) => s.name],
    ['site id', (s) => s.siteId],
    ['deploy', (s) => `${s.currentDeploy.id} (${s.currentDeploy.state})`],
    ['sso', (s) => (s.ssoRequired ? 'yes' : 'no')],
    ['role', (s) => s.role],
  ],
  model: [
    ['model', (m) => m.modelId],
    ['tier', (m) => m.tier],
    ['capabilities', (m) => m.capabilities.join(', ')],
    ['source', (m) => m.source],
  ],
  binding: [
    ['slug', (b) => b.slug],
    ['type', (b) => b.type],
    ['repo', (b) => b.repo],
    ['target', (b) => b.siteId ?? b.modelId ?? '—'],
    ['mode', (b) => b.deployMode],
  ],
})

function cell(v) {
  return String(v ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
}

/** Markdown table for one record kind, in catalog order. Returns '' for unknown kinds. */
export function toMarkdownTable(state, kind) {
  const cols = TABLE_COLUMNS[kind]
  if (!cols) return ''
  const rows = asArray(state?.[`${kind}s`])
  const head = `| ${cols.map(([h]) => h).join(' | ')} |`
  const sep = `|${cols.map(() => '---').join('|')}|`
  const body = rows.map((r) => `| ${cols.map(([, f]) => cell(f(r))).join(' | ')} |`)
  return [head, sep, ...body].join('\n')
}
