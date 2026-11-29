import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { BASE_SHA, HEAD_SHA, pullRequestPayload, pushPayload, workflowRunPayload, ZERO_SHA } from '../fixtures/github.mjs'
import { deployPayload, SITES } from '../fixtures/netlify.mjs'
import { denyRequest, heartbeat } from '../fixtures/nx.mjs'
import { completionEvent } from '../fixtures/openai.mjs'
import { normalizeEvent } from '../src/normalize/index.mjs'
import { branchName, firstLine, gitRef, iso, str, urlOn } from '../src/normalize/util.mjs'

const N = (source, event, payload) => normalizeEvent(source, event, payload)

describe('github.push', () => {
  it('extracts the allow-listed fields', () => {
    const r = N('github', 'push', pushPayload())
    assert.equal(r.ok, true)
    assert.equal(r.type, 'github.push')
    assert.equal(r.action, 'read')
    const f = r.fields
    assert.equal(f.repo, 'antonioportfelli-boop/FRAME.9')
    assert.equal(f.ref, 'refs/heads/Forge.-9')
    assert.equal(f.refKind, 'branch')
    assert.equal(f.refName, 'Forge.-9')
    assert.equal(f.before, BASE_SHA)
    assert.equal(f.after, HEAD_SHA)
    assert.equal(f.commitCount, 1)
    assert.equal(f.distinctCount, 1)
    assert.deepEqual(f.commitIds, [HEAD_SHA])
    assert.equal(f.headCommit.message, 'feat(webhook): add receipt factory')
    assert.equal(f.headCommit.author, 'antonioportfelli-boop')
    assert.equal(f.headCommit.added, 1)
    assert.equal(f.headCommit.modified, 1)
    assert.equal(f.sender, 'antonioportfelli-boop')
    assert.equal(f.defaultBranch, 'main')
    assert.match(f.compare, /^https:\/\/github\.com\//)
  })

  it('drops e-mail addresses and free text', () => {
    const text = JSON.stringify(N('github', 'push', pushPayload()))
    assert.equal(text.includes('@example.invalid'), false)
    assert.equal(text.includes('Longer body'), false)
    assert.equal(text.includes('avatars.githubusercontent.com'), false)
  })

  it('classifies tags, creation, deletion and force pushes', () => {
    const tag = N('github', 'push', pushPayload({ ref: 'refs/tags/v1.0.0', created: undefined, before: ZERO_SHA }))
    assert.equal(tag.fields.refKind, 'tag')
    assert.equal(tag.fields.created, true)
    const del = N('github', 'push', pushPayload({ after: ZERO_SHA, deleted: undefined, commits: [], head_commit: null }))
    assert.equal(del.fields.deleted, true)
    assert.equal(del.fields.headCommit, null)
    assert.equal(N('github', 'push', pushPayload({ forced: true })).fields.forced, true)
  })

  it('caps commit ids at 20', () => {
    const commits = Array.from({ length: 30 }, (_, i) => ({ id: i.toString(16).padStart(40, '0'), distinct: i % 2 === 0 }))
    const r = N('github', 'push', pushPayload({ commits }))
    assert.equal(r.fields.commitCount, 30)
    assert.equal(r.fields.commitIds.length, 20)
    assert.equal(r.fields.distinctCount, 15)
  })

  it('rejects compare URLs on foreign hosts', () => {
    assert.equal(N('github', 'push', pushPayload({ compare: 'https://evil.example/compare' })).fields.compare, null)
    assert.equal(N('github', 'push', pushPayload({ compare: 'https://github.com.evil.example/x' })).fields.compare, null)
    assert.equal(N('github', 'push', pushPayload({ compare: 'https://user:pw@github.com/x' })).fields.compare, null)
    assert.equal(N('github', 'push', pushPayload({ compare: 'javascript:alert(1)' })).fields.compare, null)
  })

  const broken = [
    ['missing repository', { repository: undefined }],
    ['bad repo name', { repository: { full_name: '../etc/passwd' } }],
    ['bad ref', { ref: 'main' }],
    ['ref with ..', { ref: 'refs/heads/a..b' }],
    ['short sha', { after: 'abc' }],
    ['upper-case sha', { before: BASE_SHA.toUpperCase() }],
  ]
  for (const [name, o] of broken) {
    it(`schema_invalid: ${name}`, () => {
      assert.equal(N('github', 'push', pushPayload(o)).code, 'schema_invalid')
    })
  }
})

describe('github.pull_request', () => {
  it('extracts PR fields and flags', () => {
    const r = N('github', 'pull_request', pullRequestPayload())
    assert.equal(r.type, 'github.pull_request')
    const f = r.fields
    assert.equal(f.number, 52)
    assert.equal(f.action, 'opened')
    assert.equal(f.state, 'open')
    assert.equal(f.title, 'feat(nx-bridge): webhook verifier + receipt factory')
    assert.equal(f.base.ref, 'Forge.-9')
    assert.equal(f.head.ref, 'feat/nx-bridge-webhooks')
    assert.equal(f.crossRepository, false)
    assert.equal(f.targetsMain, false)
    assert.deepEqual(f.labels, ['nx-bridge', 'security'])
    assert.deepEqual(f.requestedReviewers, ['antonioportfelli-boop'])
    assert.equal(r.refs.ref, 'refs/heads/Forge.-9')
  })

  it('flags fork PRs and PRs targeting main', () => {
    const fork = pullRequestPayload({}, { head: { ref: 'x', sha: HEAD_SHA, repo: { full_name: 'someone/FRAME.9' } }, base: { ref: 'main', sha: BASE_SHA, repo: { full_name: 'antonioportfelli-boop/FRAME.9' } } })
    const r = N('github', 'pull_request', fork)
    assert.equal(r.fields.crossRepository, true)
    assert.equal(r.fields.targetsMain, true)
  })

  it('records a merged PR without acting on it', () => {
    const r = N('github', 'pull_request', pullRequestPayload({ action: 'closed' }, { state: 'closed', merged: true, merged_at: '2026-11-29T05:00:00Z', merge_commit_sha: HEAD_SHA }))
    assert.equal(r.fields.merged, true)
    assert.equal(r.action, 'read')
    assert.equal(r.deny, undefined)
  })

  it('does not copy the PR body', () => {
    assert.equal(JSON.stringify(N('github', 'pull_request', pullRequestPayload())).includes('Free-text body'), false)
  })

  it('falls back to pull_request.number', () => {
    assert.equal(N('github', 'pull_request', pullRequestPayload({ number: undefined })).fields.number, 52)
  })

  for (const [name, o, po] of [
    ['unknown action', { action: 'exploded' }, {}],
    ['zero number', { number: 0 }, { number: 0 }],
    ['missing base sha', {}, { base: { ref: 'Forge.-9', sha: null } }],
    ['missing head', {}, { head: null }],
    ['missing pull_request', { pull_request: null }, {}],
  ]) {
    it(`schema_invalid: ${name}`, () => {
      const p = pullRequestPayload(o, po)
      assert.equal(N('github', 'pull_request', p).code, 'schema_invalid')
    })
  }
})

describe('github.workflow_run', () => {
  it('extracts run fields', () => {
    const r = N('github', 'workflow_run', workflowRunPayload())
    const f = r.fields
    assert.equal(r.type, 'github.workflow_run')
    assert.equal(f.runId, 12000000001)
    assert.equal(f.conclusion, 'failure')
    assert.equal(f.status, 'completed')
    assert.equal(f.headBranch, 'feat/nx-bridge-webhooks')
    assert.deepEqual(f.pullRequests, [52])
    assert.equal(f.workflowName, 'CI')
    assert.equal(r.refs.ref, 'refs/heads/feat/nx-bridge-webhooks')
  })

  it('allows a null conclusion while in progress', () => {
    const r = N('github', 'workflow_run', workflowRunPayload({ action: 'in_progress' }, { status: 'in_progress', conclusion: null }))
    assert.equal(r.fields.conclusion, null)
  })

  it('rejects an unknown conclusion', () => {
    assert.equal(N('github', 'workflow_run', workflowRunPayload({}, { conclusion: 'pwned' })).code, 'schema_invalid')
  })

  it('rejects a missing run id or head sha', () => {
    assert.equal(N('github', 'workflow_run', workflowRunPayload({}, { id: 0 })).code, 'schema_invalid')
    assert.equal(N('github', 'workflow_run', workflowRunPayload({}, { head_sha: 'x' })).code, 'schema_invalid')
  })

  it('rejects an unknown action', () => {
    assert.equal(N('github', 'workflow_run', workflowRunPayload({ action: 'rerun' })).code, 'schema_invalid')
  })

  it('nulls a malicious head branch rather than echoing it', () => {
    const r = N('github', 'workflow_run', workflowRunPayload({}, { head_branch: 'a b;$(rm -rf)' }))
    assert.equal(r.fields.headBranch, null)
    assert.equal(r.refs.ref, null)
  })
})

describe('netlify deploys', () => {
  it('maps deploy-preview context to netlify.deploy_preview with site annotation', () => {
    const r = N('netlify', 'deploy_created', deployPayload())
    assert.equal(r.type, 'netlify.deploy_preview')
    assert.equal(r.action, 'preview_meta')
    assert.equal(r.fields.knownSite, 'kratt-fabric')
    assert.equal(r.fields.ssoProtected, false)
    assert.equal(r.fields.reviewId, 52)
    assert.equal(r.fields.branch, 'feat/nx-bridge-webhooks')
    assert.equal(r.refs.previewUrl, 'https://deploy-preview-52--kratt-fabric.netlify.app/')
  })

  it('flags SSO-protected surveyed sites', () => {
    const r = N('netlify', null, deployPayload({ site: SITES.architect, context: 'production' }))
    assert.equal(r.type, 'netlify.deploy')
    assert.equal(r.fields.ssoProtected, true)
  })

  it('maps branch-deploy to netlify.deploy', () => {
    assert.equal(N('netlify', null, deployPayload({ context: 'branch-deploy' })).type, 'netlify.deploy')
  })

  it('drops admin URLs, user ids and log locations', () => {
    const text = JSON.stringify(N('netlify', null, deployPayload()))
    assert.equal(text.includes('app.netlify.com'), false)
    assert.equal(text.includes('5f0000000000000000000001'), false)
    assert.equal(text.includes('example.invalid/logs'), false)
  })

  it('refuses preview URLs off netlify.app', () => {
    const r = N('netlify', null, deployPayload({ deploy_ssl_url: 'https://evil.example', deploy_url: 'http://evil.example' }))
    assert.equal(r.fields.previewUrl, null)
  })

  it('records error states with a truncated message', () => {
    const r = N('netlify', 'deploy_failed', deployPayload({ state: 'error', error_message: `${'x'.repeat(400)}\nstack` }))
    assert.equal(r.fields.state, 'error')
    assert.equal(Array.from(r.fields.errorMessage).length, 300)
  })

  for (const [name, o] of [
    ['bad deploy id', { id: 'nope' }],
    ['bad site id', { site_id: 'kratt-fabric' }],
    ['unknown state', { state: 'exploded' }],
    ['unknown context', { context: 'staging' }],
  ]) {
    it(`schema_invalid: ${name}`, () => {
      assert.equal(N('netlify', null, deployPayload(o)).code, 'schema_invalid')
    })
  }
})

describe('openai.completion (mock)', () => {
  it('records metadata, never the generated text', () => {
    const r = N('openai', null, completionEvent({ text: 'the generated answer' }))
    assert.equal(r.type, 'openai.completion')
    assert.equal(r.action, 'complete')
    assert.equal(r.fields.source, 'mock')
    assert.equal(r.fields.outcome, 'completed')
    assert.equal(r.fields.knownMockModel, true)
    assert.equal(r.fields.outputChars, 20)
    assert.match(r.fields.outputSha256, /^[0-9a-f]{64}$/)
    assert.deepEqual(r.fields.usage, { input: 12, output: 5, total: 17 })
    assert.equal(JSON.stringify(r).includes('the generated answer'), false)
  })

  it('handles output_text shorthand and missing output', () => {
    const e = completionEvent()
    e.data.output_text = 'abc'
    assert.equal(N('openai', null, e).fields.outputChars, 3)
    const e2 = completionEvent()
    delete e2.data.output
    assert.equal(N('openai', null, e2).fields.outputChars, null)
  })

  it('flags credential-shaped content without echoing it', () => {
    const r = N('openai', null, completionEvent({ text: 'here: sk-ABCDEFGHIJKLMNOP' }))
    assert.equal(r.fields.credentialShapeDetected, true)
    assert.equal(JSON.stringify(r).includes('sk-ABCDEFGHIJKLMNOP'), false)
  })

  it('marks unknown models', () => {
    assert.equal(N('openai', null, completionEvent({ model: 'gpt-9-ultra' })).fields.knownMockModel, false)
  })

  it('maps failed/cancelled/incomplete outcomes', () => {
    for (const t of ['response.failed', 'response.cancelled', 'response.incomplete']) {
      assert.equal(N('openai', null, completionEvent({ type: t })).fields.outcome, t.slice(9))
    }
  })

  it('schema_invalid: non-string type', () => {
    assert.equal(N('openai', null, { ...completionEvent(), type: 7 }).code, 'schema_invalid')
  })

  it('rejects other event types as unsupported', () => {
    assert.equal(N('openai', null, completionEvent({ type: 'batch.completed' })).code, 'unsupported_event')
  })

  for (const [name, o] of [
    ['object not event', { object: 'response' }],
    ['bad id', { id: 'nope' }],
    ['missing data', { data: null }],
    ['bad response id', { data: { id: 'x' } }],
  ]) {
    it(`schema_invalid: ${name}`, () => assert.equal(N('openai', null, completionEvent(o)).code, 'schema_invalid'))
  }
})

describe('nx.heartbeat / nx.deny', () => {
  it('normalises a heartbeat with sorted checks', () => {
    const r = N('nx', 'heartbeat', heartbeat())
    assert.equal(r.type, 'nx.heartbeat')
    assert.deepEqual(Object.keys(r.fields.checks), ['audit', 'nonce-store', 'rate-limit'])
    assert.equal(r.fields.operational, false)
  })

  it('drops invalid checks and caps the count', () => {
    const checks = { ok: 'pass', bad: 'maybe', 'has space': 'pass' }
    for (let i = 0; i < 40; i += 1) checks[`c${String(i).padStart(2, '0')}`] = 'warn'
    const r = N('nx', 'heartbeat', heartbeat({ checks }))
    assert.equal(r.fields.checks.bad, undefined)
    assert.equal(r.fields.checks['has space'], undefined)
    assert.equal(Object.keys(r.fields.checks).length, 32)
  })

  it('reclassifies a heartbeat smuggling a side-effect request as nx.deny', () => {
    for (const o of [{ requestedAction: 'merge' }, { command: 'deploy.publish' }, { sideEffect: 'force-push' }, { operational: true }]) {
      const r = N('nx', 'heartbeat', heartbeat(o))
      assert.equal(r.type, 'nx.deny', JSON.stringify(o))
      assert.equal(r.action, 'deny')
      assert.ok(r.deny.sideEffect)
    }
  })

  it('records humanApproved claims but still denies', () => {
    const r = N('nx', 'deny', denyRequest({ humanApproved: true }))
    assert.equal(r.type, 'nx.deny')
    assert.equal(r.fields.humanApprovedClaim, true)
    assert.equal(r.fields.sideEffect, 'deploy')
  })

  it('deny without a recognisable side effect is schema_invalid', () => {
    assert.equal(N('nx', 'deny', denyRequest({ requestedAction: 'make coffee' })).code, 'schema_invalid')
  })

  for (const [name, o] of [
    ['bad agent id', { agentId: 'a b' }],
    ['negative seq', { seq: -1 }],
    ['unknown status', { status: 'zombie' }],
  ]) {
    it(`schema_invalid: ${name}`, () => assert.equal(N('nx', 'heartbeat', heartbeat(o)).code, 'schema_invalid'))
  }
})

describe('cross-source side-effect smuggling', () => {
  it('flags a GitHub payload carrying requestedAction', () => {
    const r = N('github', 'push', pushPayload({ requestedAction: 'merge' }))
    assert.equal(r.ok, true)
    assert.deepEqual(r.deny, { sideEffect: 'merge', field: 'requestedAction' })
  })

  it('flags a Netlify payload asking to publish', () => {
    assert.equal(N('netlify', null, deployPayload({ command: 'publish' })).deny.sideEffect, 'publish')
  })

  it('non-object payloads and unknown sources fail', () => {
    assert.equal(N('github', 'push', []).code, 'schema_invalid')
    assert.equal(N('netlify', null, 'x').code, 'schema_invalid')
    assert.equal(N('gitlab', 'push', {}).code, 'unknown_source')
  })
})

describe('normaliser utilities', () => {
  it('str truncates by code points', () => {
    assert.equal(str('😀😀😀', 2), '😀…')
    assert.equal(str(5), null)
  })

  it('firstLine takes the first line', () => {
    assert.equal(firstLine('a\r\nb'), 'a')
  })

  it('gitRef enforces ref rules', () => {
    for (const ok of ['refs/heads/main', 'refs/heads/Forge.-9', 'refs/tags/v1', 'refs/pull/52/head']) assert.equal(gitRef(ok), ok)
    for (const bad of ['main', 'refs/heads/', 'refs/heads/a..b', 'refs/heads/.hidden', 'refs/heads/x.lock', 'refs/heads/a b', 'refs/heads/a~1', 'refs/heads/a@{1}', 'refs//x']) {
      assert.equal(gitRef(bad), null, bad)
    }
  })

  it('branchName validates through gitRef', () => {
    assert.equal(branchName('feat/x'), 'feat/x')
    assert.equal(branchName(''), null)
    assert.equal(branchName('a:b'), null)
  })

  it('iso requires a zone', () => {
    assert.equal(iso('2026-11-29T04:30:00Z'), '2026-11-29T04:30:00Z')
    assert.equal(iso('2026-11-29 04:30'), null)
  })

  it('urlOn accepts subdomains only on listed hosts', () => {
    assert.equal(urlOn('https://a.netlify.app/x', ['netlify.app']), 'https://a.netlify.app/x')
    assert.equal(urlOn('https://netlify.app.evil.example', ['netlify.app']), null)
    assert.equal(urlOn('ftp://a.netlify.app', ['netlify.app']), null)
    assert.equal(urlOn('x'.repeat(3000), ['netlify.app']), null)
  })
})
