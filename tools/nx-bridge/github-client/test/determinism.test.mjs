import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { canonicalize } from '../_common/integration-api.mjs'
import { createFakeGitHub } from '../fake/server.mjs'
import { buildWorld } from '../fake/world.mjs'
import { createGitHubClient } from '../src/client.mjs'
import { FRAME9, ORG, fixedClock, recordingSleep } from './helpers.mjs'

async function scenario(seed, fakeSeed = 'nx-fake-github') {
  const clock = fixedClock()
  const server = createFakeGitHub({ seed: fakeSeed, clock })
  const gh = createGitHubClient({ transport: server.transport, env: {}, seed, clock, sleep: recordingSleep(clock) })
  server.inject({ path: '/repos/antonioportfelli-boop/FRAME.9/tags', status: 429, headers: { 'retry-after': '1' } })
  const out = []
  out.push(await gh.repos.get(FRAME9))
  out.push(await gh.repos.get(FRAME9))
  out.push(await gh.tags.list(FRAME9))
  out.push(await gh.compare.commits({ ...FRAME9, base: 'main', head: 'Forge.-9' }))
  out.push(await gh.paginate(gh.repos.listForOrg, { org: ORG, per_page: 4 }))
  out.push(await gh.pulls.merge(FRAME9))
  out.push(await gh.repos.get({ owner: '-bad-', repo: 'x' }))
  return { out, audit: gh.audit.entries() }
}

describe('determinism', () => {
  test('same seed and clock produce byte-identical canonical envelopes, receipts and audit chain', async () => {
    const a = await scenario('seed-alpha')
    const b = await scenario('seed-alpha')
    assert.equal(canonicalize(a.out), canonicalize(b.out))
    assert.equal(JSON.stringify(a.out), JSON.stringify(b.out))
    assert.equal(canonicalize(a.audit), canonicalize(b.audit))
  })

  test('a different client seed changes digests and receipt ids but not data', async () => {
    const a = await scenario('seed-alpha')
    const b = await scenario('seed-beta')
    assert.notEqual(a.out[0].digest, b.out[0].digest)
    assert.notEqual(a.out[0].receipt.id, b.out[0].receipt.id)
    assert.deepEqual(a.out[0].output.data, b.out[0].output.data)
    assert.equal(a.out[0].repro.seed, 'seed-alpha')
  })

  test('receipt ids and nonces are unique within a client run', async () => {
    const { out } = await scenario('seed-alpha')
    const ids = out.map((r) => r.receipt.id)
    const nonces = out.map((r) => r.receipt.nonce)
    assert.equal(new Set(ids).size, ids.length)
    assert.equal(new Set(nonces).size, nonces.length)
    for (const id of ids) assert.match(id, /^nxr_[0-9a-f]{32}$/)
    assert.equal(out[0].receipt.ts, '2026-11-29T04:15:00.000Z')
  })

  test('the fake world is a pure function of its seed and keeps surveyed SHAs', () => {
    const one = buildWorld('w1')
    const two = buildWorld('w1')
    const three = buildWorld('w2')
    const frame = (w) => w.repos.get('antonioportfelli-boop/frame.9')
    assert.equal(canonicalize([...frame(one).commits.keys()]), canonicalize([...frame(two).commits.keys()]))
    assert.notEqual(canonicalize([...frame(one).commits.keys()]), canonicalize([...frame(three).commits.keys()]))
    for (const w of [one, three]) {
      assert.equal(frame(w).branches.get('Forge.-9').sha, '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed')
      assert.equal(frame(w).branches.get('main').sha, '058293438757c6df5eb6d4d20c6562f1d318caca')
    }
  })

  test('receipts can be signed with an injected secret and are stable', async () => {
    const make = () => createGitHubClient({ env: {}, seed: 's', clock: fixedClock(), receiptSecret: 'unit-test-signing-key' })
    const a = await make().pulls.merge(FRAME9)
    const b = await make().pulls.merge(FRAME9)
    assert.match(a.receipt.signature.hex, /^[0-9a-f]{64}$/)
    assert.equal(a.receipt.signature.hex, b.receipt.signature.hex)
    const unsigned = await createGitHubClient({ env: {}, clock: fixedClock() }).pulls.merge(FRAME9)
    assert.equal(unsigned.receipt.signature.hex, '')
  })
})
