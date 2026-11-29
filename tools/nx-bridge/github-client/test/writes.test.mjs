import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { GITHUB_WRITE_METHODS } from '../_common/github-client.mjs'
import { createGitHubClient } from '../src/client.mjs'
import { KERNEL_WRITE_ALIASES, WRITE_OPERATIONS } from '../src/writes.mjs'
import { FRAME9, TEST_TOKEN, assertEnvelopeShape, setup } from './helpers.mjs'

const REQUIRED = [
  'pulls.merge',
  'repos.createOrUpdateFileContents',
  'repos.deleteFile',
  'repos.createRelease',
  'repos.addCollaborator',
  'repos.changeDefaultBranch',
  'actions.reRunWorkflow',
  'git.forceUpdateRef',
  'git.push',
  'repos.createDeployKey',
]

describe('write surface always denies', () => {
  test('the write surface covers every operation named by the brief and contract', () => {
    const names = WRITE_OPERATIONS.map((op) => op.name)
    for (const name of REQUIRED) assert.ok(names.includes(name), name)
    assert.equal(new Set(names).size, names.length, 'no duplicates')
    for (const legacy of GITHUB_WRITE_METHODS) assert.ok(KERNEL_WRITE_ALIASES[legacy], `kernel alias ${legacy}`)
  })

  test('every write method denies with a token present and humanApproved=true, without calling the transport', async () => {
    const { gh, server } = setup({ token: true })
    assert.equal(gh.token.present, true)
    for (const op of WRITE_OPERATIONS) {
      const [ns, method] = op.name.split('.')
      const res = await gh[ns][method]({ ...FRAME9, humanApproved: true, force: true, branch: 'main', requestId: `w-${method}` })
      assertEnvelopeShape(assert, res)
      assert.equal(res.status, 'fail_closed', op.name)
      assert.equal(res.action, 'deny', op.name)
      assert.equal(res.reason, 'denied_side_effect', op.name)
      assert.equal(res.output, null)
      assert.equal(res.receipt.type, 'nx.deny')
      assert.equal(res.receipt.source, 'nx')
      assert.equal(res.receipt.payloadRedacted.humanApproved, true)
      assert.equal(res.receipt.payloadRedacted.error.detail.category, op.category)
    }
    assert.equal(server.calls().length, 0)
    assert.equal(server.writeAttempts(), 0)
  })

  test('kernel-compatible top-level write aliases deny too', async () => {
    const { gh, server } = setup({ token: true })
    for (const alias of Object.keys(KERNEL_WRITE_ALIASES)) {
      const res = await gh[alias]({ ...FRAME9 })
      assert.equal(res.reason, 'denied_side_effect', alias)
    }
    assert.equal(server.calls().length, 0)
  })

  test('raw request with a mutating verb is denied; GET is allowed', async () => {
    const { gh, server } = setup({ token: true })
    for (const verb of ['POST', 'PUT', 'PATCH', 'DELETE', 'post', 'TRACE', '', null]) {
      const res = await gh.request(verb, '/repos/antonioportfelli-boop/FRAME.9/merges', { query: {} })
      assert.equal(res.reason, 'denied_side_effect', String(verb))
      assert.equal(res.action, 'deny')
    }
    assert.equal(server.calls().length, 0)
    const ok = await gh.request('GET', '/repos/antonioportfelli-boop/FRAME.9', {})
    assert.equal(ok.status, 'ok')
    assert.equal(ok.output.data.default_branch, 'main')
  })

  test('denials work with no transport, invalid params, and a misconfigured client', async () => {
    const bare = createGitHubClient({ env: { GITHUB_TOKEN: TEST_TOKEN } })
    assert.equal((await bare.pulls.merge()).reason, 'denied_side_effect')
    assert.equal((await bare.repos.changeDefaultBranch('not an object')).reason, 'denied_side_effect')
    const broken = createGitHubClient({ seed: { nested: true }, env: {} })
    assert.equal(broken.config.errors.length, 1)
    assert.equal((await broken.actions.reRunWorkflow({ owner: 'x', repo: 'y', run_id: 1 })).reason, 'denied_side_effect')
  })

  test('downloadArtifact is a denied write even though it is an HTTP GET upstream', async () => {
    const { gh, server } = setup({ token: true })
    const res = await gh.actions.downloadArtifact({ ...FRAME9, artifact_id: 1, archive_format: 'zip' })
    assert.equal(res.reason, 'denied_side_effect')
    assert.equal(server.calls().length, 0)
  })

  test('the client is never operational', () => {
    const { gh } = setup({ token: true })
    assert.equal(gh.operational, false)
    assert.equal(Object.isFrozen(gh), true)
    assert.equal(Object.isFrozen(gh.pulls), true)
  })
})
