/**
 * Immutable catalog state plus memoized lookup indexes.
 *
 * A state is plain JSON data:
 *   { snapshotId, surveyedAt, source, repos[], sites[], models[], bindings[] }
 * with every record already normalized (see records.mjs) and every array
 * sorted by record id so two equal catalogs always serialize identically.
 */
import { asArray, deepFreeze, digestOf, stableSort, compareScalars } from './util.mjs'
import { repoKey } from './validate.mjs'

export const STATE_COLLECTIONS = Object.freeze(['repos', 'sites', 'models', 'bindings'])
export const KIND_TO_COLLECTION = Object.freeze({ repo: 'repos', site: 'sites', model: 'models', binding: 'bindings' })

const byId = (a, b) => compareScalars(a.id, b.id, { caseInsensitive: false })

export function buildState({ snapshotId = '', surveyedAt = null, source = 'fixture', repos, sites, models, bindings } = {}) {
  return deepFreeze({
    snapshotId: String(snapshotId ?? ''),
    surveyedAt: surveyedAt ?? null,
    source: String(source ?? 'fixture'),
    repos: stableSort(asArray(repos), byId),
    sites: stableSort(asArray(sites), byId),
    models: stableSort(asArray(models), byId),
    bindings: stableSort(asArray(bindings), byId),
  })
}

export function emptyState() {
  return buildState({ snapshotId: 'empty', surveyedAt: null, source: 'empty' })
}

/** Digest over records only; snapshot metadata does not change catalog identity. */
export function recordsDigest(state) {
  return digestOf({
    repos: asArray(state?.repos),
    sites: asArray(state?.sites),
    models: asArray(state?.models),
    bindings: asArray(state?.bindings),
  })
}

export function stateDigest(state) {
  return digestOf(state ?? null)
}

export function allRecords(state) {
  const out = []
  for (const c of STATE_COLLECTIONS) out.push(...asArray(state?.[c]))
  return out
}

export function countRecords(state) {
  return Object.freeze({
    repos: asArray(state?.repos).length,
    sites: asArray(state?.sites).length,
    models: asArray(state?.models).length,
    bindings: asArray(state?.bindings).length,
    total: allRecords(state).length,
  })
}

const INDEX_CACHE = new WeakMap()

/** Builds (once per state object) the lookup maps used by find*(). */
export function indexState(state) {
  if (state && typeof state === 'object' && INDEX_CACHE.has(state)) return INDEX_CACHE.get(state)
  const index = {
    byId: new Map(),
    repoByKey: new Map(),
    siteBySiteId: new Map(),
    siteByName: new Map(),
    modelByName: new Map(),
    bindingsByRepoKey: new Map(),
    bindingsBySiteId: new Map(),
    bindingsByModelId: new Map(),
  }
  for (const r of allRecords(state)) index.byId.set(r.id, r)
  for (const r of asArray(state?.repos)) index.repoByKey.set(r.fullName.toLowerCase(), r)
  for (const s of asArray(state?.sites)) {
    index.siteBySiteId.set(s.siteId, s)
    index.siteByName.set(s.name, s)
  }
  for (const m of asArray(state?.models)) {
    index.modelByName.set(m.modelId, m)
    for (const a of asArray(m.aliases)) if (!index.modelByName.has(a)) index.modelByName.set(a, m)
  }
  const push = (map, key, value) => {
    if (!key) return
    if (!map.has(key)) map.set(key, [])
    map.get(key).push(value)
  }
  for (const b of asArray(state?.bindings)) {
    push(index.bindingsByRepoKey, b.repo.toLowerCase(), b)
    push(index.bindingsBySiteId, b.siteId, b)
    push(index.bindingsByModelId, b.modelId, b)
  }
  if (state && typeof state === 'object') INDEX_CACHE.set(state, index)
  return index
}

export function getById(state, id) {
  if (typeof id !== 'string') return null
  return indexState(state).byId.get(id) ?? null
}

export function findRepo(state, ref) {
  if (typeof ref !== 'string') return null
  if (ref.startsWith('repo:')) return getById(state, ref) ?? findRepo(state, ref.slice(5))
  const key = repoKey(ref)
  return key ? indexState(state).repoByKey.get(key) ?? null : null
}

export function findSite(state, ref) {
  if (typeof ref !== 'string' || !ref) return null
  const index = indexState(state)
  if (ref.startsWith('site:')) return index.byId.get(ref) ?? null
  return index.siteBySiteId.get(ref) ?? index.siteByName.get(ref.toLowerCase()) ?? null
}

export function findModel(state, ref) {
  if (typeof ref !== 'string' || !ref) return null
  const index = indexState(state)
  if (ref.startsWith('model:')) return index.byId.get(ref) ?? null
  return index.modelByName.get(ref.toLowerCase()) ?? null
}

export function findBinding(state, ref) {
  if (typeof ref !== 'string' || !ref) return null
  return getById(state, ref.startsWith('binding:') ? ref : `binding:${ref}`)
}

export function bindingsForRepo(state, ref) {
  const repo = findRepo(state, ref)
  if (!repo) return []
  return (indexState(state).bindingsByRepoKey.get(repo.fullName.toLowerCase()) ?? []).slice()
}

export function bindingsForSite(state, ref) {
  const site = findSite(state, ref)
  if (!site) return []
  return (indexState(state).bindingsBySiteId.get(site.siteId) ?? []).slice()
}

export function bindingsForModel(state, ref) {
  const model = findModel(state, ref)
  if (!model) return []
  return (indexState(state).bindingsByModelId.get(model.modelId) ?? []).slice()
}

/** Returns a new state with `records` replacing same-id records and `removeIds` dropped. */
export function withRecords(state, records, removeIds = [], meta = {}) {
  const remove = new Set(asArray(removeIds))
  const next = { repos: new Map(), sites: new Map(), models: new Map(), bindings: new Map() }
  for (const c of STATE_COLLECTIONS) for (const r of asArray(state?.[c])) if (!remove.has(r.id)) next[c].set(r.id, r)
  for (const r of asArray(records)) {
    const c = KIND_TO_COLLECTION[r?.kind]
    if (c) next[c].set(r.id, r)
  }
  return buildState({
    snapshotId: meta.snapshotId ?? state?.snapshotId,
    surveyedAt: meta.surveyedAt ?? state?.surveyedAt,
    source: meta.source ?? state?.source,
    repos: [...next.repos.values()],
    sites: [...next.sites.values()],
    models: [...next.models.values()],
    bindings: [...next.bindings.values()],
  })
}
