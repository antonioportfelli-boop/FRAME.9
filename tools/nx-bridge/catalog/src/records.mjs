/**
 * Record normalizers for the four catalog kinds: repo, site, model, binding.
 *
 * Each `normalize*` takes loosely-typed input (from a fixture, an injected
 * snapshot, or a refresh proposal) and returns
 *   { ok: true,  record, errors: [] }       on success, record deep-frozen
 *   { ok: false, record: null, errors }     on failure
 * Normalizers never throw and never read the clock or env.
 */
import { asArray, asBoolean, asString, asTrimmed, deepFreeze, isPlainObject, uniqueStrings } from './util.mjs'
import {
  createErrorList,
  isBranchName,
  isCommitSha,
  isDeployState,
  isGithubLogin,
  isIsoTimestamp,
  isModelId,
  isNetlifyAppUrl,
  isNetlifyObjectId,
  isNetlifySiteId,
  isNetlifySiteName,
  isPublicHttpUrl,
  isRepoName,
  parseRepoRef,
} from './validate.mjs'

export const RECORD_KINDS = Object.freeze(['repo', 'site', 'model', 'binding'])
export const OWNER_TYPES = Object.freeze(['user', 'org'])
export const WAVES = Object.freeze(['in_wave', 'catalog_only', 'out_of_wave'])
export const TARGET_POLICIES = Object.freeze(['allowed', 'do_not_target'])
export const SITE_ROLES = Object.freeze(['product', 'platform', 'internal', 'unknown'])
export const MODEL_TIERS = Object.freeze(['flagship', 'general', 'small', 'reasoning'])
export const MODEL_CAPABILITIES = Object.freeze(['chat', 'tools', 'vision', 'json_mode', 'reasoning'])
export const BINDING_TYPES = Object.freeze(['repo_site', 'repo_model'])
export const DEPLOY_MODES = Object.freeze(['none', 'preview_only', 'manual'])

const MAX_NOTES = 500
const MAX_TAGS = 16

function fail(errors) {
  return Object.freeze({ ok: false, record: null, errors: Object.freeze(errors.slice()) })
}

function pass(record) {
  return Object.freeze({ ok: true, record: deepFreeze(record), errors: Object.freeze([]) })
}

function normalizeNotes(value, list, field = 'notes') {
  const notes = asTrimmed(value)
  if (notes.length > MAX_NOTES) list.add(field, 'too_long', `${field} exceeds ${MAX_NOTES} characters`)
  return notes
}

function normalizeTags(value, list) {
  if (value !== undefined && !Array.isArray(value)) list.add('tags', 'type', 'tags must be an array of strings')
  const tags = uniqueStrings(value).map((t) => t.toLowerCase())
  if (tags.length > MAX_TAGS) list.add('tags', 'too_many', `at most ${MAX_TAGS} tags`)
  for (const t of tags) {
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(t)) list.add('tags', 'format', `tag "${t}" must be [a-z0-9_-], max 32`)
  }
  return [...new Set(tags)].sort()
}

function normalizeOptionalTs(value, list, field) {
  if (value === undefined || value === null || value === '') return null
  if (!isIsoTimestamp(value)) {
    list.add(field, 'format', `${field} must be an ISO-8601 timestamp with zone`)
    return null
  }
  return value
}

function enumField(value, allowed, fallback, list, field) {
  const v = value === undefined || value === null ? fallback : value
  if (!allowed.includes(v)) {
    list.add(field, 'enum', `${field} must be one of ${allowed.join(', ')}`)
    return fallback
  }
  return v
}

export function repoRecordId(fullName) {
  return `repo:${fullName}`
}

export function siteRecordId(siteId) {
  return `site:${siteId}`
}

export function modelRecordId(modelId) {
  return `model:${modelId}`
}

export function bindingRecordId(slug) {
  return `binding:${slug}`
}

/**
 * Repo record.
 * Required: owner + name (or fullName), ownerType, defaultBranch.
 * Optional: defaultHeadSha, workTarget { branch, sha }, fork, parent, wave,
 * targetPolicy, policyLocked, notes, tags, surveyedAt, headTime.
 */
export function normalizeRepo(input) {
  const list = createErrorList()
  if (!isPlainObject(input)) {
    list.add('', 'type', 'repo record must be an object')
    return fail(list.errors)
  }
  let owner = asTrimmed(input.owner)
  let name = asTrimmed(input.name)
  if ((!owner || !name) && typeof input.fullName === 'string') {
    const ref = parseRepoRef(input.fullName)
    if (ref) {
      owner = owner || ref.owner
      name = name || ref.name
    }
  }
  list.require(isGithubLogin(owner), 'owner', 'format', 'owner must be a valid GitHub login')
  list.require(isRepoName(name), 'name', 'format', 'name must be a valid repository name')
  const fullName = `${owner}/${name}`
  if (typeof input.fullName === 'string' && input.fullName.trim() && input.fullName.trim() !== fullName) {
    list.add('fullName', 'mismatch', 'fullName must equal owner/name')
  }
  const ownerType = enumField(input.ownerType, OWNER_TYPES, 'user', list, 'ownerType')
  const defaultBranch = asTrimmed(input.defaultBranch, 'main') || 'main'
  list.require(isBranchName(defaultBranch), 'defaultBranch', 'format', 'defaultBranch must be a valid branch name')

  let defaultHeadSha = null
  if (input.defaultHeadSha !== undefined && input.defaultHeadSha !== null) {
    if (isCommitSha(input.defaultHeadSha)) defaultHeadSha = input.defaultHeadSha
    else list.add('defaultHeadSha', 'sha_format', 'defaultHeadSha must be 40 lowercase hex characters')
  }

  const wave = enumField(input.wave, WAVES, 'catalog_only', list, 'wave')
  const targetPolicy = enumField(input.targetPolicy, TARGET_POLICIES, 'allowed', list, 'targetPolicy')
  const policyLocked = asBoolean(input.policyLocked, targetPolicy === 'do_not_target')
  if (input.policyLocked !== undefined && typeof input.policyLocked !== 'boolean') {
    list.add('policyLocked', 'type', 'policyLocked must be boolean')
  }

  let workTarget = null
  if (input.workTarget !== undefined && input.workTarget !== null) {
    if (!isPlainObject(input.workTarget)) {
      list.add('workTarget', 'type', 'workTarget must be { branch, sha }')
    } else {
      const branch = asTrimmed(input.workTarget.branch)
      const sha = input.workTarget.sha
      list.require(isBranchName(branch), 'workTarget.branch', 'format', 'workTarget.branch must be a valid branch name')
      list.require(isCommitSha(sha), 'workTarget.sha', 'sha_format', 'workTarget.sha must be 40 lowercase hex characters')
      workTarget = { branch, sha: isCommitSha(sha) ? sha : null }
    }
  }
  if (workTarget && targetPolicy === 'do_not_target') {
    list.add('workTarget', 'policy', 'a do_not_target repository cannot carry a work target')
  }
  if (workTarget && wave !== 'in_wave') {
    list.add('workTarget', 'policy', 'only in_wave repositories carry a work target')
  }
  if (wave === 'in_wave' && targetPolicy === 'allowed' && !workTarget) {
    list.add('workTarget', 'required', 'an in_wave, allowed repository needs a work target')
  }

  const fork = asBoolean(input.fork, false)
  let parent = null
  if (input.parent !== undefined && input.parent !== null) {
    const ref = parseRepoRef(input.parent)
    if (ref) parent = ref.fullName
    else list.add('parent', 'format', 'parent must be owner/name')
  }
  if (parent && !fork) list.add('parent', 'policy', 'only forks carry a parent')

  const record = {
    kind: 'repo',
    id: repoRecordId(fullName),
    owner,
    name,
    fullName,
    ownerType,
    defaultBranch,
    defaultHeadSha,
    workTarget,
    fork,
    parent,
    wave,
    targetPolicy,
    policyLocked,
    notes: normalizeNotes(input.notes, list),
    tags: normalizeTags(input.tags, list),
    headTime: normalizeOptionalTs(input.headTime, list, 'headTime'),
    surveyedAt: normalizeOptionalTs(input.surveyedAt, list, 'surveyedAt'),
  }
  return list.ok ? pass(record) : fail(list.errors)
}

/**
 * Netlify site record (metadata only; never a deploy instruction).
 * Required: siteId, name, teamId, primaryUrl, currentDeploy { id, state }.
 */
export function normalizeSite(input) {
  const list = createErrorList()
  if (!isPlainObject(input)) {
    list.add('', 'type', 'site record must be an object')
    return fail(list.errors)
  }
  const siteId = asTrimmed(input.siteId)
  const name = asTrimmed(input.name)
  const teamId = asTrimmed(input.teamId)
  const primaryUrl = asTrimmed(input.primaryUrl)
  list.require(isNetlifySiteId(siteId), 'siteId', 'format', 'siteId must be a lowercase UUID')
  list.require(isNetlifySiteName(name), 'name', 'format', 'name must be a Netlify site slug')
  list.require(isNetlifyObjectId(teamId), 'teamId', 'format', 'teamId must be 24 lowercase hex characters')
  if (!isPublicHttpUrl(primaryUrl)) {
    list.add('primaryUrl', 'format', 'primaryUrl must be a public http(s) URL without credentials or query')
  }
  const isAppDomain = isNetlifyAppUrl(primaryUrl)
  if (isAppDomain && name && new URL(primaryUrl).hostname !== `${name}.netlify.app`) {
    list.add('primaryUrl', 'mismatch', 'a *.netlify.app primaryUrl must match the site name')
  }

  let currentDeploy = null
  if (!isPlainObject(input.currentDeploy)) {
    list.add('currentDeploy', 'required', 'currentDeploy { id, state } is required')
  } else {
    const id = asTrimmed(input.currentDeploy.id)
    const state = asTrimmed(input.currentDeploy.state)
    list.require(isNetlifyObjectId(id), 'currentDeploy.id', 'format', 'deploy id must be 24 lowercase hex characters')
    list.require(isDeployState(state), 'currentDeploy.state', 'enum', 'deploy state is not a known Netlify state')
    currentDeploy = { id, state }
  }
  if (input.ssoRequired !== undefined && typeof input.ssoRequired !== 'boolean') {
    list.add('ssoRequired', 'type', 'ssoRequired must be boolean')
  }
  if (input.claimed !== undefined && typeof input.claimed !== 'boolean') {
    list.add('claimed', 'type', 'claimed must be boolean')
  }
  const record = {
    kind: 'site',
    id: siteRecordId(siteId),
    siteId,
    name,
    teamId,
    primaryUrl,
    customDomain: isAppDomain ? false : Boolean(primaryUrl),
    currentDeploy,
    ssoRequired: asBoolean(input.ssoRequired, false),
    claimed: asBoolean(input.claimed, true),
    role: enumField(input.role, SITE_ROLES, 'unknown', list, 'role'),
    notes: normalizeNotes(input.notes, list),
    tags: normalizeTags(input.tags, list),
    surveyedAt: normalizeOptionalTs(input.surveyedAt, list, 'surveyedAt'),
  }
  return list.ok ? pass(record) : fail(list.errors)
}

/**
 * OpenAI mock model record. `source` is always `mock` and `live` is always
 * false this wave; a record that claims otherwise is rejected.
 */
export function normalizeModel(input) {
  const list = createErrorList()
  if (!isPlainObject(input)) {
    list.add('', 'type', 'model record must be an object')
    return fail(list.errors)
  }
  const modelId = asTrimmed(input.modelId)
  list.require(isModelId(modelId), 'modelId', 'format', 'modelId must be [a-z0-9.-], max 64')
  const provider = asString(input.provider, 'openai')
  if (provider !== 'openai') list.add('provider', 'enum', 'provider must be openai')
  const source = asString(input.source, 'mock')
  if (source !== 'mock') list.add('source', 'operational_denied', 'source must be mock this wave')
  if (input.live !== undefined && input.live !== false) list.add('live', 'operational_denied', 'live must be false this wave')
  const tier = enumField(input.tier, MODEL_TIERS, 'general', list, 'tier')
  const caps = uniqueStrings(input.capabilities)
  for (const c of caps) {
    if (!MODEL_CAPABILITIES.includes(c)) list.add('capabilities', 'enum', `unknown capability "${c}"`)
  }
  if (!caps.includes('chat')) list.add('capabilities', 'required', 'every model must support chat')
  const mockMaxTokens = input.mockMaxTokens ?? 256
  if (!Number.isInteger(mockMaxTokens) || mockMaxTokens < 1 || mockMaxTokens > 32768) {
    list.add('mockMaxTokens', 'range', 'mockMaxTokens must be an integer in [1, 32768]')
  }
  const family = asTrimmed(input.family) || modelId.split('-').slice(0, 2).join('-')
  const aliases = uniqueStrings(input.aliases).map((a) => a.toLowerCase())
  for (const a of aliases) {
    if (!isModelId(a)) list.add('aliases', 'format', `alias "${a}" is not a valid model id`)
    if (a === modelId) list.add('aliases', 'duplicate', 'an alias must differ from modelId')
  }
  const record = {
    kind: 'model',
    id: modelRecordId(modelId),
    modelId,
    provider: 'openai',
    source: 'mock',
    live: false,
    family,
    tier,
    capabilities: caps.filter((c) => MODEL_CAPABILITIES.includes(c)).sort(),
    aliases: aliases.sort(),
    mockMaxTokens: Number.isInteger(mockMaxTokens) ? mockMaxTokens : 256,
    notes: normalizeNotes(input.notes, list),
    tags: normalizeTags(input.tags, list),
  }
  return list.ok ? pass(record) : fail(list.errors)
}

/**
 * Binding record. `repo_site` links a repository to a Netlify site (or to no
 * site, which documents "no auto-deploy"); `repo_model` links a repository to
 * a mock model. `autoDeploy` must be false this wave.
 */
export function normalizeBinding(input) {
  const list = createErrorList()
  if (!isPlainObject(input)) {
    list.add('', 'type', 'binding record must be an object')
    return fail(list.errors)
  }
  const slug = asTrimmed(input.slug)
  list.require(/^[a-z0-9][a-z0-9-]{0,63}$/.test(slug), 'slug', 'format', 'slug must be [a-z0-9-], max 64')
  const type = enumField(input.type, BINDING_TYPES, 'repo_site', list, 'type')
  const ref = parseRepoRef(input.repo)
  list.require(Boolean(ref), 'repo', 'format', 'repo must be owner/name')
  if (input.autoDeploy !== undefined && input.autoDeploy !== false) {
    list.add('autoDeploy', 'auto_deploy_denied', 'autoDeploy must be false this wave')
  }

  let siteId = null
  let modelId = null
  let deployMode = 'none'
  let productionBranch = null
  if (type === 'repo_site') {
    if (input.siteId !== undefined && input.siteId !== null) {
      if (isNetlifySiteId(input.siteId)) siteId = input.siteId
      else list.add('siteId', 'format', 'siteId must be a lowercase UUID')
    }
    deployMode = enumField(input.deployMode, DEPLOY_MODES, siteId ? 'preview_only' : 'none', list, 'deployMode')
    if (!siteId && deployMode !== 'none') list.add('deployMode', 'policy', 'a binding without a site must use deployMode none')
    if (siteId && deployMode === 'none') list.add('deployMode', 'policy', 'a binding with a site must not use deployMode none')
    if (input.productionBranch !== undefined && input.productionBranch !== null) {
      if (isBranchName(input.productionBranch)) productionBranch = input.productionBranch
      else list.add('productionBranch', 'format', 'productionBranch must be a valid branch name')
    }
    if (productionBranch && !siteId) list.add('productionBranch', 'policy', 'productionBranch needs a site')
    if (input.modelId !== undefined && input.modelId !== null) list.add('modelId', 'policy', 'repo_site bindings carry no model')
  } else {
    if (isModelId(input.modelId)) modelId = input.modelId
    else list.add('modelId', 'format', 'repo_model bindings need a valid modelId')
    if (input.siteId !== undefined && input.siteId !== null) list.add('siteId', 'policy', 'repo_model bindings carry no site')
    if (input.deployMode !== undefined && input.deployMode !== 'none') list.add('deployMode', 'policy', 'repo_model bindings never deploy')
  }

  const rule = asTrimmed(input.rule)
  list.require(rule.length > 0 && rule.length <= 200, 'rule', 'required', 'rule must state the binding rule (1-200 chars)')

  const record = {
    kind: 'binding',
    id: bindingRecordId(slug),
    slug,
    type,
    repo: ref ? ref.fullName : '',
    siteId,
    modelId,
    deployMode,
    productionBranch,
    autoDeploy: false,
    rule,
    notes: normalizeNotes(input.notes, list),
    tags: normalizeTags(input.tags, list),
  }
  return list.ok ? pass(record) : fail(list.errors)
}

const NORMALIZERS = Object.freeze({
  repo: normalizeRepo,
  site: normalizeSite,
  model: normalizeModel,
  binding: normalizeBinding,
})

/** Dispatches on `kind`. Unknown kinds yield a single `unknown_kind` error. */
export function normalizeRecord(kind, input) {
  const fn = NORMALIZERS[kind]
  if (!fn) {
    return Object.freeze({
      ok: false,
      record: null,
      errors: Object.freeze([Object.freeze({ field: 'kind', code: 'unknown_kind', message: `unknown kind ${String(kind)}` })]),
    })
  }
  return fn(input)
}

/** Normalizes an array of inputs of one kind, prefixing error fields with the index. */
export function normalizeMany(kind, inputs) {
  const records = []
  const errors = []
  asArray(inputs).forEach((input, index) => {
    const res = normalizeRecord(kind, input)
    if (res.ok) records.push(res.record)
    else for (const e of res.errors) errors.push(Object.freeze({ ...e, field: `${kind}s[${index}]${e.field ? `.${e.field}` : ''}` }))
  })
  if (!Array.isArray(inputs) && inputs !== undefined) {
    errors.push(Object.freeze({ field: `${kind}s`, code: 'type', message: `${kind}s must be an array` }))
  }
  return { records, errors }
}
