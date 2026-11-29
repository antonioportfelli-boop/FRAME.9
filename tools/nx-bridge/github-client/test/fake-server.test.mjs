import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { ACCOUNTS, FRAME9_COMMITS, ORG_LOGIN, REPOSITORIES, USER_LOGIN } from '../fake/catalog.mjs'
import { gitBlobSha } from '../fake/prng.mjs'
import { compilePattern, matchPattern, splitPath } from '../fake/router.mjs'
import { createFakeGitHub } from '../fake/server.mjs'
import { FRAME9, TEST_TOKEN, setup } from './helpers.mjs'

describe('fake GitHub catalog', () => {
  test('covers both owners with surveyed default branches and head SHAs', () => {
    const owners = new Set(REPOSITORIES.map((r) => r.owner))
    assert.deepEqual([...owners].sort(), [ORG_LOGIN, USER_LOGIN].sort())
    const heads = Object.fromEntries(REPOSITORIES.flatMap((r) => r.branches.filter((b) => b.head).map((b) => [`${r.owner}/${r.name}@${b.name}`, b.head])))
    assert.deepEqual(heads, {
      'antonioportfelli-boop/FRAME.9@main': '058293438757c6df5eb6d4d20c6562f1d318caca',
      'antonioportfelli-boop/FRAME.9@Forge.-9': '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed',
      'antonioportfelli-boop/Frame-3.9-Main-Hub@main': '9ed05c9697db8b1d8abeabedfa4df617c4060cb6',
      '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-@main': '1da5fd84d9ebb0a796326e3453d052ca73bc7650',
      '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-AURA-ULTIMA@main': '4a43a646b09febdda31808c5ead0efa6f4ae5939',
      '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK@main': '366236350151be2c96600e4114db7d26e8de8cf2',
    })
    assert.ok(REPOSITORIES.every((r) => r.defaultBranch === 'main'))
    assert.ok(FRAME9_COMMITS.every((c) => /^[0-9a-f]{40}$/.test(c.sha)))
    assert.equal(ACCOUNTS.find((a) => a.login === ORG_LOGIN).type, 'Organization')
  })

  test('catalog fixtures contain no credential-shaped strings', () => {
    const text = JSON.stringify({ REPOSITORIES, ACCOUNTS, FRAME9_COMMITS })
    assert.equal(/gh[pousr]_[A-Za-z0-9]{8,}|github_pat_|sk-[A-Za-z0-9]{8,}|nfp_|Bearer\s/.test(text), false)
  })

  test('the work branch of FRAME.9 is Forge.-9, distinct from the default branch', async () => {
    const { gh, server } = setup()
    const repo = await gh.repos.get(FRAME9)
    assert.equal(repo.output.data.default_branch, 'main')
    const frame = server.catalog.repositories.find((r) => r.fullName === 'antonioportfelli-boop/FRAME.9')
    assert.deepEqual(frame.branches.map((b) => b.name).sort(), ['Forge.-9', 'main'])
    assert.equal(server.world.repos.get('antonioportfelli-boop/frame.9').def.workBranch, 'Forge.-9')
  })

  test('lookups are case-insensitive like GitHub', async () => {
    const { gh } = setup()
    const res = await gh.repos.get({ owner: 'ANTONIOPORTFELLI-BOOP', repo: 'frame.9' })
    assert.equal(res.output.data.full_name, 'antonioportfelli-boop/FRAME.9')
  })

  test('private fixtures are 404 for anonymous callers and visible with a registered token', async () => {
    const privateRepo = { owner: USER_LOGIN, name: 'nx-private-fixture', defaultBranch: 'main', private: true, language: null, branches: [{ name: 'main', head: null, protected: false }], headDate: '2026-11-01T00:00:00Z', workflows: [] }
    const anon = setup({ fake: { extraRepos: [privateRepo] } })
    assert.equal((await anon.gh.repos.get({ owner: USER_LOGIN, repo: 'nx-private-fixture' })).reason, 'http_404')
    const authed = setup({ token: true, fake: { extraRepos: [privateRepo] } })
    const res = await authed.gh.repos.get({ owner: USER_LOGIN, repo: 'nx-private-fixture' })
    assert.equal(res.status, 'ok')
    assert.equal(res.output.data.visibility, 'private')
  })

  test('the empty repository answers 409 on commits and 404 on contents', async () => {
    const { gh } = setup()
    const empty = { owner: USER_LOGIN, repo: 'jubilant-space-meme' }
    const commits = await gh.commits.list(empty)
    assert.equal(commits.reason, 'http_409')
    assert.match(commits.receipt.payloadRedacted.error.github.message, /empty/)
    assert.equal((await gh.contents.get(empty)).reason, 'http_404')
    assert.deepEqual((await gh.branches.list(empty)).output.data, [])
  })

  test('unknown commit refs answer 422 with GitHub error details', async () => {
    const { gh } = setup()
    const res = await gh.commits.get({ ...FRAME9, ref: 'deadbeef' })
    assert.equal(res.reason, 'http_422')
    assert.deepEqual(res.receipt.payloadRedacted.error.github.errors, [{ resource: 'Commit', field: 'sha', code: 'invalid' }])
  })

  test('the write trap counts direct mutating calls to the transport', async () => {
    const server = createFakeGitHub()
    const res = await server.transport.request({ method: 'PUT', path: '/repos/antonioportfelli-boop/FRAME.9/pulls/1/merge', headers: {} })
    assert.equal(res.status, 404)
    assert.equal(server.writeAttempts(), 1)
  })

  test('unknown credentials and unsupported API versions are rejected by the fake', async () => {
    const server = createFakeGitHub({ tokens: [TEST_TOKEN] })
    assert.equal((await server.transport.request({ method: 'GET', path: '/user', headers: { Authorization: 'Bearer nope' } })).status, 401)
    assert.equal((await server.transport.request({ method: 'GET', path: '/user', headers: { Authorization: `token ${TEST_TOKEN}` } })).status, 200)
    assert.equal((await server.transport.request({ method: 'GET', path: '/rate_limit', headers: { 'X-GitHub-Api-Version': '1999-01-01' } })).status, 400)
  })

  test('file blobs use real git blob ids', async () => {
    const { gh } = setup()
    const res = await gh.contents.get({ ...FRAME9, path: 'README.md' })
    const text = Buffer.from(res.output.data.content.replace(/\n/g, ''), 'base64').toString('utf8')
    assert.equal(res.output.data.sha, gitBlobSha(text))
    assert.equal(gitBlobSha(''), 'e69de29bb2d1d6434b8b29ae775ad8c2e48c5391')
  })
})

describe('fake router', () => {
  test('matches params, trailing-suffix splats and rejects malformed encodings', () => {
    const p = compilePattern('/repos/:owner/:repo/commits/*ref/status')
    assert.deepEqual(matchPattern(p, splitPath('/repos/o/r/commits/feat/x/status')), { owner: 'o', repo: 'r', ref: 'feat/x' })
    assert.equal(matchPattern(p, splitPath('/repos/o/r/commits/status')), null)
    assert.deepEqual(splitPath('/repos/o/r/branches/Forge.-9'), ['repos', 'o', 'r', 'branches', 'Forge.-9'])
    assert.equal(splitPath('/bad/%E0%A4%A'), null)
    assert.equal(splitPath('relative'), null)
  })
})
