/**
 * Pinned schema registry for nx-integration/v1.
 *
 * Schemas are read from ../schemas/*.json with the strict JSON reader (local
 * file reads only, no network), meta-checked, deep-frozen and indexed once.
 * Remote `$ref`s are never fetched: anything outside the registry resolves to
 * `ref_remote_denied`.
 */
import { readFileSync } from 'node:fs'
import { makeError } from './error-codes.mjs'
import { cloneJson, deepFreeze } from './equal.mjs'
import { checkSchema } from './meta.mjs'
import { safeParseJson } from './safe-json.mjs'
import { createValidator } from './validator.mjs'

export const PINNED_API_VERSION = 'nx-integration/v1'
export const SCHEMA_BASE = 'https://nx-bridge.invalid/schema/v1/'

/** Short name -> file name. Order is the documented order in README.md. */
export const SCHEMA_FILES = Object.freeze({
  common: 'common.json',
  'reason-code': 'reason-code.json',
  envelope: 'envelope.json',
  receipt: 'receipt.json',
  'webhook-headers': 'webhook-headers.json',
  'github-request': 'github-request.json',
  'github-response': 'github-response.json',
  'netlify-project': 'netlify-project.json',
  'netlify-deploy': 'netlify-deploy.json',
  'openai-request': 'openai-request.json',
  'openai-response': 'openai-response.json',
  'audit-entry': 'audit-entry.json',
  'catalog-record': 'catalog-record.json',
  'orchestrator-event': 'orchestrator-event.json',
  'token-state': 'token-state.json',
})

export const SCHEMA_NAMES = Object.freeze(Object.keys(SCHEMA_FILES))

const SCHEMA_DIR = new URL('../schemas/', import.meta.url)

/** Read and parse one schema file. Never throws; returns `{ ok, doc, errors }`. */
export function loadSchemaFile(file) {
  let text
  try {
    text = readFileSync(new URL(file, SCHEMA_DIR), 'utf8')
  } catch {
    return { ok: false, doc: null, errors: [makeError('ref_unresolved', { keyword: 'load', params: { file } })] }
  }
  const parsed = safeParseJson(text)
  if (!parsed.ok) return { ok: false, doc: null, errors: parsed.errors }
  return { ok: true, doc: parsed.value, errors: [] }
}

/**
 * Turn `name`, `name#anchor`, `name#/json/pointer` or an absolute `$id` into a
 * registry URI. Returns null for anything that is not in the pinned set.
 */
export function toSchemaUri(ref) {
  if (typeof ref !== 'string' || ref.length === 0 || ref.length > 512) return null
  if (ref.startsWith(SCHEMA_BASE)) return ref
  const hash = ref.indexOf('#')
  const name = hash === -1 ? ref : ref.slice(0, hash)
  const frag = hash === -1 ? '' : ref.slice(hash)
  if (!Object.prototype.hasOwnProperty.call(SCHEMA_FILES, name)) return null
  return `${SCHEMA_BASE}${SCHEMA_FILES[name]}${frag}`
}

/**
 * Build a registry. `extraSchemas` lets tests and sibling lanes add local
 * documents (they must have an absolute `$id` outside SCHEMA_BASE so they can
 * never shadow a pinned schema).
 */
export function createRegistry({ extraSchemas = [], limits = {}, stepBudget, unknownFormat } = {}) {
  const docs = new Map()
  const health = []
  for (const [name, file] of Object.entries(SCHEMA_FILES)) {
    const loaded = loadSchemaFile(file)
    if (!loaded.ok) {
      health.push({ name, errors: loaded.errors })
      continue
    }
    const meta = checkSchema(loaded.doc)
    if (!meta.ok) health.push({ name, errors: meta.errors })
    if (loaded.doc.$id !== `${SCHEMA_BASE}${file}`) {
      health.push({ name, errors: [makeError('schema_invalid', { keyword: '$id', params: { expected: `${SCHEMA_BASE}${file}`, found: loaded.doc.$id ?? null } })] })
    }
    docs.set(name, deepFreeze(loaded.doc))
  }
  const extras = []
  for (const extra of Array.isArray(extraSchemas) ? extraSchemas : []) {
    const id = extra && typeof extra === 'object' ? extra.$id : null
    if (typeof id !== 'string' || id.startsWith(SCHEMA_BASE)) {
      health.push({ name: String(id), errors: [makeError('schema_invalid', { keyword: '$id', params: { detail: 'extra schema needs an absolute $id outside the pinned base' } })] })
      continue
    }
    const meta = checkSchema(extra, { requireDialect: false })
    if (!meta.ok) health.push({ name: id, errors: meta.errors })
    extras.push(deepFreeze(cloneJson(extra)))
  }
  const validator = createValidator({ schemas: [...docs.values(), ...extras], limits, stepBudget, unknownFormat })
  const healthy = health.length === 0

  function validate(ref, value, options = {}) {
    if (!healthy) {
      return Object.freeze({ valid: false, errors: Object.freeze([makeError('schema_invalid', { keyword: 'registry', params: { detail: 'registry failed its load-time meta-check' } })]), stats: Object.freeze({ steps: 0, nodes: 0 }) })
    }
    const uri = toSchemaUri(ref) ?? (typeof ref === 'string' && extras.some((e) => ref.startsWith(e.$id)) ? ref : null)
    if (!uri) {
      return Object.freeze({ valid: false, errors: Object.freeze([makeError('ref_unresolved', { keyword: 'registry', params: { ref: String(ref) } })]), stats: Object.freeze({ steps: 0, nodes: 0 }) })
    }
    return validator.validate(uri, value, options)
  }

  return Object.freeze({
    apiVersion: PINNED_API_VERSION,
    operational: false,
    healthy,
    health: Object.freeze(health.map((h) => Object.freeze({ name: h.name, errors: Object.freeze([...h.errors]) }))),
    names: () => SCHEMA_NAMES,
    ids: () => validator.ids(),
    anchors: () => validator.anchors(),
    has: (ref) => {
      const uri = toSchemaUri(ref)
      return Boolean(uri) && validator.has(uri)
    },
    /** Return a mutable deep copy so callers cannot alter the pinned document. */
    get: (name) => (docs.has(name) ? cloneJson(docs.get(name)) : null),
    validate,
  })
}

let pinned = null

/** Lazily-built process-wide pinned registry. */
export function pinnedRegistry() {
  if (!pinned) pinned = createRegistry()
  return pinned
}

/** True only for the exact pinned version string. */
export function isPinnedVersion(v) {
  return v === PINNED_API_VERSION
}
