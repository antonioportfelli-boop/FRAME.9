/**
 * Local integration catalog: repos, Netlify sites and mock model ids.
 *
 * Fixture-backed (survey of 2026-11-29, INTEGRATION-API.md / BUILD-NX-COMMAND.md).
 * These are lookup data, not live targets; nothing here is fetched.
 */
import { NETLIFY_FIXTURES } from '../_common/netlify-client.mjs'
import { OPENAI_MOCK_MODELS } from '../_common/openai-adapter.mjs'

export const DEFAULT_REPOS = Object.freeze([
  Object.freeze({
    fullName: 'antonioportfelli-boop/FRAME.9',
    owner: 'antonioportfelli-boop',
    name: 'FRAME.9',
    defaultBranch: 'main',
    workBranch: 'Forge.-9',
    allowedPrBases: Object.freeze(['Forge.-9']),
    linkedSites: Object.freeze([]),
    targetable: true,
  }),
  Object.freeze({
    fullName: '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-',
    owner: '3XTRINITY-CORPORATION-AND-SOFTWARE',
    name: 'STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-',
    defaultBranch: 'main',
    workBranch: 'main',
    allowedPrBases: Object.freeze(['main']),
    linkedSites: Object.freeze([]),
    targetable: true,
  }),
  Object.freeze({
    fullName: '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-AURA-ULTIMA',
    owner: '3XTRINITY-CORPORATION-AND-SOFTWARE',
    name: 'STEEL-AURA-ULTIMA',
    defaultBranch: 'main',
    workBranch: 'main',
    allowedPrBases: Object.freeze(['main']),
    linkedSites: Object.freeze([]),
    targetable: true,
  }),
  Object.freeze({
    fullName: '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK',
    owner: '3XTRINITY-CORPORATION-AND-SOFTWARE',
    name: 'APEX-OFFER-DESK',
    defaultBranch: 'main',
    workBranch: 'main',
    allowedPrBases: Object.freeze(['main']),
    linkedSites: Object.freeze(['f07f0144-9ba2-40b2-a151-840932c4142f']),
    targetable: true,
  }),
  Object.freeze({
    fullName: 'antonioportfelli-boop/KRATT-PRIME',
    owner: 'antonioportfelli-boop',
    name: 'KRATT-PRIME',
    defaultBranch: 'main',
    workBranch: 'main',
    allowedPrBases: Object.freeze([]),
    linkedSites: Object.freeze([]),
    targetable: false,
  }),
])

function freezeRepo(r) {
  return Object.freeze({
    fullName: `${r.owner}/${r.name}`,
    owner: r.owner,
    name: r.name,
    defaultBranch: r.defaultBranch ?? 'main',
    workBranch: r.workBranch ?? r.defaultBranch ?? 'main',
    allowedPrBases: Object.freeze([...(r.allowedPrBases ?? [r.workBranch ?? 'main'])]),
    linkedSites: Object.freeze([...(r.linkedSites ?? [])]),
    targetable: r.targetable !== false,
  })
}

/**
 * @param {{ repos?: object[], sites?: object[], models?: string[] }} [opts]
 */
export function createCatalog(opts = {}) {
  const repos = new Map()
  const sites = new Map()
  const models = new Set(Array.isArray(opts.models) ? opts.models.filter((m) => typeof m === 'string') : OPENAI_MOCK_MODELS)
  for (const r of Array.isArray(opts.repos) ? opts.repos : DEFAULT_REPOS) {
    if (r && typeof r.owner === 'string' && typeof r.name === 'string') {
      const fr = freezeRepo(r)
      repos.set(fr.fullName.toLowerCase(), fr)
    }
  }
  for (const s of Array.isArray(opts.sites) ? opts.sites : NETLIFY_FIXTURES) {
    if (s && typeof s.siteId === 'string') sites.set(s.siteId, Object.freeze({ ...s }))
  }
  let lookups = 0
  let misses = 0

  function lookupRepo(fullName) {
    lookups += 1
    if (typeof fullName !== 'string') {
      misses += 1
      return null
    }
    const hit = repos.get(fullName.toLowerCase()) ?? null
    if (!hit) misses += 1
    return hit
  }

  function lookupSite(siteId) {
    lookups += 1
    const hit = typeof siteId === 'string' ? sites.get(siteId) ?? null : null
    if (!hit) misses += 1
    return hit
  }

  function siteByName(name) {
    for (const s of sites.values()) if (s.name === name) return s
    return null
  }

  function reposForSite(siteId) {
    return [...repos.values()].filter((r) => r.linkedSites.includes(siteId))
  }

  /** Is `base` an allowed PR base for this repo? Untargetable repos allow none. */
  function isAllowedPrBase(fullName, base) {
    const r = repos.get(String(fullName ?? '').toLowerCase())
    if (!r || !r.targetable) return false
    return r.allowedPrBases.includes(base)
  }

  return Object.freeze({
    lookupRepo,
    lookupSite,
    siteByName,
    reposForSite,
    isAllowedPrBase,
    hasModel: (m) => models.has(m),
    repos: () => [...repos.values()],
    sites: () => [...sites.values()],
    models: () => [...models],
    stats: () => ({ repos: repos.size, sites: sites.size, models: models.size, lookups, misses }),
  })
}
