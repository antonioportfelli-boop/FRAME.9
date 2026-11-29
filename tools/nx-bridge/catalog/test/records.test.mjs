import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  normalizeBinding,
  normalizeMany,
  normalizeModel,
  normalizeRecord,
  normalizeRepo,
  normalizeSite,
} from '../src/records.mjs'
import { SHA_A, SHA_B } from './helpers.mjs'

const codes = (res) => res.errors.map((e) => `${e.field}:${e.code}`)

const baseRepo = {
  owner: 'antonioportfelli-boop',
  name: 'demo',
  ownerType: 'user',
  defaultBranch: 'main',
  wave: 'catalog_only',
}

const baseSite = {
  siteId: '00000000-0000-4000-8000-000000000001',
  name: 'demo-site',
  teamId: '0123456789abcdef01234567',
  primaryUrl: 'https://demo-site.netlify.app',
  currentDeploy: { id: 'abcdefabcdefabcdefabcdef', state: 'ready' },
}

test('normalizeRepo: minimal record gets defaults and is frozen', () => {
  const res = normalizeRepo(baseRepo)
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  const r = res.record
  assert.equal(r.kind, 'repo')
  assert.equal(r.id, 'repo:antonioportfelli-boop/demo')
  assert.equal(r.fullName, 'antonioportfelli-boop/demo')
  assert.equal(r.defaultHeadSha, null)
  assert.equal(r.workTarget, null)
  assert.equal(r.targetPolicy, 'allowed')
  assert.equal(r.policyLocked, false)
  assert.deepEqual([...r.tags], [])
  assert.ok(Object.isFrozen(r))
  assert.ok(Object.isFrozen(r.tags))
})

test('normalizeRepo: fullName alone is enough to derive owner and name', () => {
  const res = normalizeRepo({ fullName: 'antonioportfelli-boop/demo', ownerType: 'user' })
  assert.equal(res.ok, true)
  assert.equal(res.record.owner, 'antonioportfelli-boop')
  assert.equal(res.record.name, 'demo')
})

test('normalizeRepo: fullName that disagrees with owner/name is rejected', () => {
  const res = normalizeRepo({ ...baseRepo, fullName: 'someone/else' })
  assert.deepEqual(codes(res), ['fullName:mismatch'])
})

test('normalizeRepo: non-object input', () => {
  for (const bad of [null, 'repo', 42, []]) {
    const res = normalizeRepo(bad)
    assert.equal(res.ok, false)
    assert.equal(res.record, null)
    assert.equal(res.errors[0].code, 'type')
  }
})

test('normalizeRepo: SHA fields must be full lowercase hex', () => {
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, defaultHeadSha: 'abc1234' })), ['defaultHeadSha:sha_format'])
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, defaultHeadSha: SHA_A.toUpperCase() })), ['defaultHeadSha:sha_format'])
  const wt = normalizeRepo({ ...baseRepo, wave: 'in_wave', workTarget: { branch: 'dev', sha: 'nope' } })
  assert.deepEqual(codes(wt), ['workTarget.sha:sha_format'])
})

test('normalizeRepo: in_wave allowed repo requires a work target', () => {
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, wave: 'in_wave' })), ['workTarget:required'])
  const ok = normalizeRepo({ ...baseRepo, wave: 'in_wave', workTarget: { branch: 'dev', sha: SHA_A } })
  assert.equal(ok.ok, true)
  assert.deepEqual({ ...ok.record.workTarget }, { branch: 'dev', sha: SHA_A })
})

test('normalizeRepo: work target only on in_wave, never on do_not_target', () => {
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, workTarget: { branch: 'dev', sha: SHA_A } })), ['workTarget:policy'])
  const dnt = normalizeRepo({ ...baseRepo, wave: 'in_wave', targetPolicy: 'do_not_target', workTarget: { branch: 'dev', sha: SHA_A } })
  assert.ok(codes(dnt).includes('workTarget:policy'))
})

test('normalizeRepo: do_not_target defaults to policyLocked', () => {
  const res = normalizeRepo({ ...baseRepo, targetPolicy: 'do_not_target' })
  assert.equal(res.record.policyLocked, true)
  const explicit = normalizeRepo({ ...baseRepo, targetPolicy: 'do_not_target', policyLocked: false })
  assert.equal(explicit.record.policyLocked, false)
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, policyLocked: 'yes' })), ['policyLocked:type'])
})

test('normalizeRepo: enum and format errors are all reported', () => {
  const res = normalizeRepo({ owner: '-bad', name: 'x/y', ownerType: 'team', defaultBranch: 'a..b', wave: 'soon', targetPolicy: 'maybe' })
  assert.deepEqual(codes(res).sort(), ['defaultBranch:format', 'name:format', 'owner:format', 'ownerType:enum', 'targetPolicy:enum', 'wave:enum'])
})

test('normalizeRepo: fork parent rules', () => {
  const ok = normalizeRepo({ ...baseRepo, fork: true, parent: 'https://github.com/3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME.git' })
  assert.equal(ok.record.parent, '3XTRINITY-CORPORATION-AND-SOFTWARE/KRATT-PRIME')
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, parent: 'a/b' })), ['parent:policy'])
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, fork: true, parent: 'not a repo' })), ['parent:format'])
})

test('normalizeRepo: tags are lowercased, deduped, sorted and validated', () => {
  const res = normalizeRepo({ ...baseRepo, tags: ['Beta', 'alpha', 'beta', ' alpha '] })
  assert.deepEqual([...res.record.tags], ['alpha', 'beta'])
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, tags: 'alpha' })), ['tags:type'])
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, tags: ['bad tag'] })), ['tags:format'])
  const many = Array.from({ length: 17 }, (_, i) => `t${i}`)
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, tags: many })), ['tags:too_many'])
})

test('normalizeRepo: notes length and timestamps', () => {
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, notes: 'x'.repeat(501) })), ['notes:too_long'])
  assert.deepEqual(codes(normalizeRepo({ ...baseRepo, headTime: '2026-11-29' })), ['headTime:format'])
  assert.equal(normalizeRepo({ ...baseRepo, surveyedAt: '' }).record.surveyedAt, null)
})

test('normalizeSite: valid record', () => {
  const res = normalizeSite(baseSite)
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  assert.equal(res.record.id, 'site:00000000-0000-4000-8000-000000000001')
  assert.equal(res.record.ssoRequired, false)
  assert.equal(res.record.claimed, true)
  assert.equal(res.record.role, 'unknown')
  assert.equal(res.record.customDomain, false)
})

test('normalizeSite: custom domain is detected, netlify.app host must match name', () => {
  assert.equal(normalizeSite({ ...baseSite, primaryUrl: 'https://www.example.com' }).record.customDomain, true)
  assert.deepEqual(codes(normalizeSite({ ...baseSite, primaryUrl: 'https://other.netlify.app' })), ['primaryUrl:mismatch'])
})

test('normalizeSite: field errors', () => {
  const res = normalizeSite({
    siteId: 'nope',
    name: 'Bad Name',
    teamId: 'short',
    primaryUrl: 'https://x.example.com/?token=abc',
    currentDeploy: { id: 'short', state: 'live' },
    ssoRequired: 'yes',
    claimed: 1,
    role: 'boss',
  })
  assert.deepEqual(codes(res).sort(), [
    'claimed:type',
    'currentDeploy.id:format',
    'currentDeploy.state:enum',
    'name:format',
    'primaryUrl:format',
    'role:enum',
    'siteId:format',
    'ssoRequired:type',
    'teamId:format',
  ])
  assert.deepEqual(codes(normalizeSite({ ...baseSite, currentDeploy: null })), ['currentDeploy:required'])
})

test('normalizeModel: defaults and frozen arrays', () => {
  const res = normalizeModel({ modelId: 'gpt-4o', capabilities: ['tools', 'chat'] })
  assert.equal(res.ok, true)
  assert.equal(res.record.id, 'model:gpt-4o')
  assert.equal(res.record.source, 'mock')
  assert.equal(res.record.live, false)
  assert.equal(res.record.tier, 'general')
  assert.equal(res.record.family, 'gpt-4o')
  assert.equal(res.record.mockMaxTokens, 256)
  assert.deepEqual([...res.record.capabilities], ['chat', 'tools'])
})

test('normalizeModel: live or non-mock source is denied', () => {
  assert.deepEqual(codes(normalizeModel({ modelId: 'gpt-4o', capabilities: ['chat'], live: true })), ['live:operational_denied'])
  assert.deepEqual(codes(normalizeModel({ modelId: 'gpt-4o', capabilities: ['chat'], source: 'live' })), ['source:operational_denied'])
  assert.deepEqual(codes(normalizeModel({ modelId: 'gpt-4o', capabilities: ['chat'], provider: 'other' })), ['provider:enum'])
})

test('normalizeModel: capability, alias and budget validation', () => {
  assert.deepEqual(codes(normalizeModel({ modelId: 'gpt-4o', capabilities: ['tools'] })), ['capabilities:required'])
  assert.deepEqual(codes(normalizeModel({ modelId: 'gpt-4o', capabilities: ['chat', 'teleport'] })), ['capabilities:enum'])
  assert.deepEqual(codes(normalizeModel({ modelId: 'gpt-4o', capabilities: ['chat'], aliases: ['gpt-4o'] })), ['aliases:duplicate'])
  assert.deepEqual(codes(normalizeModel({ modelId: 'gpt-4o', capabilities: ['chat'], aliases: ['bad alias'] })), ['aliases:format'])
  for (const bad of [0, -1, 1.5, 40000, '256']) {
    assert.deepEqual(codes(normalizeModel({ modelId: 'gpt-4o', capabilities: ['chat'], mockMaxTokens: bad })), ['mockMaxTokens:range'], String(bad))
  }
  const aliased = normalizeModel({ modelId: 'gpt-4o', capabilities: ['chat'], aliases: ['ChatGPT-4o'] })
  assert.deepEqual([...aliased.record.aliases], ['chatgpt-4o'])
})

test('normalizeBinding: repo_site with site defaults to preview_only', () => {
  const res = normalizeBinding({ slug: 'demo', type: 'repo_site', repo: 'a/b', siteId: baseSite.siteId, rule: 'demo rule' })
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  assert.equal(res.record.deployMode, 'preview_only')
  assert.equal(res.record.autoDeploy, false)
  assert.equal(res.record.id, 'binding:demo')
})

test('normalizeBinding: repo_site without site must be deployMode none', () => {
  assert.equal(normalizeBinding({ slug: 'x', repo: 'a/b', rule: 'r' }).record.deployMode, 'none')
  assert.deepEqual(codes(normalizeBinding({ slug: 'x', repo: 'a/b', deployMode: 'manual', rule: 'r' })), ['deployMode:policy'])
  assert.deepEqual(codes(normalizeBinding({ slug: 'x', repo: 'a/b', siteId: baseSite.siteId, deployMode: 'none', rule: 'r' })), ['deployMode:policy'])
  assert.deepEqual(codes(normalizeBinding({ slug: 'x', repo: 'a/b', productionBranch: 'main', rule: 'r' })), ['productionBranch:policy'])
})

test('normalizeBinding: autoDeploy true is denied', () => {
  const res = normalizeBinding({ slug: 'x', repo: 'a/b', siteId: baseSite.siteId, autoDeploy: true, rule: 'r' })
  assert.deepEqual(codes(res), ['autoDeploy:auto_deploy_denied'])
  assert.deepEqual(codes(normalizeBinding({ slug: 'x', repo: 'a/b', autoDeploy: 'false', rule: 'r' })), ['autoDeploy:auto_deploy_denied'])
})

test('normalizeBinding: repo_model rules', () => {
  const ok = normalizeBinding({ slug: 'm', type: 'repo_model', repo: 'a/b', modelId: 'gpt-4o', rule: 'r' })
  assert.equal(ok.ok, true)
  assert.equal(ok.record.siteId, null)
  assert.deepEqual(codes(normalizeBinding({ slug: 'm', type: 'repo_model', repo: 'a/b', rule: 'r' })), ['modelId:format'])
  assert.deepEqual(codes(normalizeBinding({ slug: 'm', type: 'repo_model', repo: 'a/b', modelId: 'gpt-4o', siteId: baseSite.siteId, rule: 'r' })), ['siteId:policy'])
  assert.deepEqual(codes(normalizeBinding({ slug: 'm', type: 'repo_model', repo: 'a/b', modelId: 'gpt-4o', deployMode: 'preview_only', rule: 'r' })), ['deployMode:policy'])
  assert.deepEqual(codes(normalizeBinding({ slug: 's', repo: 'a/b', modelId: 'gpt-4o', rule: 'r' })), ['modelId:policy'])
})

test('normalizeBinding: slug, repo and rule validation', () => {
  const res = normalizeBinding({ slug: 'Bad Slug', repo: 'not-a-repo', rule: '' })
  assert.deepEqual(codes(res).sort(), ['repo:format', 'rule:required', 'slug:format'])
  assert.deepEqual(codes(normalizeBinding({ slug: 'x', repo: 'a/b', rule: 'r'.repeat(201) })), ['rule:required'])
  assert.deepEqual(codes(normalizeBinding({ slug: 'x', repo: 'a/b', type: 'repo_db', rule: 'r' })), ['type:enum'])
})

test('normalizeRecord dispatches and rejects unknown kinds', () => {
  assert.equal(normalizeRecord('repo', baseRepo).ok, true)
  assert.equal(normalizeRecord('site', baseSite).ok, true)
  const bad = normalizeRecord('volume', {})
  assert.equal(bad.ok, false)
  assert.equal(bad.errors[0].code, 'unknown_kind')
})

test('normalizeMany prefixes field paths with the index', () => {
  const res = normalizeMany('repo', [baseRepo, { ...baseRepo, name: 'bad/name' }, { ...baseRepo, name: 'two', defaultHeadSha: SHA_B }])
  assert.equal(res.records.length, 2)
  assert.deepEqual(res.errors.map((e) => `${e.field}:${e.code}`), ['repos[1].name:format'])
  const notArray = normalizeMany('site', 'x')
  assert.deepEqual(notArray.errors.map((e) => e.code), ['type'])
})

test('normalized records round-trip through their normalizer unchanged', () => {
  for (const [kind, input] of [
    ['repo', { ...baseRepo, wave: 'in_wave', workTarget: { branch: 'dev', sha: SHA_A }, tags: ['x'] }],
    ['site', { ...baseSite, ssoRequired: true, tags: ['y'] }],
    ['model', { modelId: 'o4-mini', family: 'o4', tier: 'reasoning', capabilities: ['chat', 'reasoning'], aliases: ['o4m'] }],
    ['binding', { slug: 'b', repo: 'a/b', siteId: baseSite.siteId, productionBranch: 'main', rule: 'r' }],
  ]) {
    const first = normalizeRecord(kind, input).record
    const second = normalizeRecord(kind, { ...first }).record
    assert.deepEqual(second, first, kind)
  }
})
