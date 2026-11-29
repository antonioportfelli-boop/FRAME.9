import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createTelemetry, createClock, createGithubClient, createNetlifyClient, createOpenaiAdapter, createAuditLog, buildReceipt, verifyWebhook, failClosed, publicTokenState, resolveToken } from '../index.mjs'
import { ENV_NAMES as ENV } from '../_common/integration-api.mjs'
import { FAKE_ENV, FAKE_SECRETS, secretValues } from '../fixtures/tokens.mjs'
import { createMockTransport, createStatusTransport } from '../fixtures/transport.mjs'
import { SITE_FIXTURES } from '../fixtures/catalog.mjs'

function assertNoSecret(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const secret of secretValues()) {
    assert.equal(text.includes(secret), false)
  }
}

describe('copied kernels stay fail-closed and redacted', () => {
  it('github write methods deny and reads require an injected transport', async () => {
    const client = createGithubClient({ env: {}, seed: 'gh' })
    const denied = await client.mergePull({ requestId: 'm1' })
    assert.equal(denied.status, 'fail_closed')
    assert.equal(denied.reason, 'denied_side_effect')
    const noTransport = await client.getRepo('antonioportfelli-boop', 'FRAME.9', { requestId: 'r1' })
    assert.equal(noTransport.status, 'fail_closed')
    assert.equal(noTransport.reason, 'transport_forbidden')
  })

  it('github reads through an injected transport and redacts response bodies', async () => {
    const transport = createMockTransport({ seed: 'gh' })
    const client = createGithubClient({ env: FAKE_ENV, transport, seed: 'gh' })
    assert.equal(client.token.present, true)
    assert.equal(typeof client.token.fingerprint, 'string')
    assert.equal(client.token.token, undefined)
    const res = await client.getRepo('antonioportfelli-boop', 'FRAME.9', { requestId: 'r2' })
    assert.equal(res.status, 'ok')
    assertNoSecret(res)
    const c403 = createGithubClient({ env: {}, transport: createStatusTransport(403), seed: 'gh' })
    const once = await c403.getRepo('antonioportfelli-boop', 'FRAME.9', { requestId: 'r4' })
    assert.equal(once.status, 'fail_closed')
    assert.equal(once.reason, 'http_403')
  })

  it('netlify deploy methods deny; preview_meta uses the injected transport', async () => {
    const transport = createMockTransport()
    const client = createNetlifyClient({ env: {}, transport, seed: 'nf' })
    const deny = await client.publish({ requestId: 'd1' })
    assert.equal(deny.status, 'fail_closed')
    const projects = await client.getProjects({}, { requestId: 'p1' })
    assert.equal(projects.status, 'ok')
    assert.equal(projects.action, 'preview_meta')
    const site = SITE_FIXTURES[0]
    const one = await client.getProject(site.siteId, { requestId: 'p2' })
    assert.equal(one.status, 'ok')
    assertNoSecret(one)
  })

  it('openai default is a deterministic mock and live mode is denied', async () => {
    const adapter = createOpenaiAdapter({ env: {}, seed: 'oa' })
    const messages = [{ role: 'user', content: 'hello from the fixture' }]
    const a = await adapter.complete({ requestId: 'c1', model: 'gpt-4o-mini', messages, seed: 'oa' })
    const b = await adapter.complete({ requestId: 'c1', model: 'gpt-4o-mini', messages, seed: 'oa' })
    assert.equal(a.status, 'ok')
    assert.equal(a.reason, 'mock')
    assert.equal(a.output.source, 'mock')
    assert.equal(JSON.stringify(a.output), JSON.stringify(b.output))
    const live = await adapter.complete({ requestId: 'c2', model: 'gpt-4o-mini', messages, mode: 'live', seed: 'oa' })
    assert.equal(live.status, 'fail_closed')
    assert.equal(live.reason, 'denied_side_effect')
    const secret = await adapter.complete({
      requestId: 'c3',
      messages: [{ role: 'user', content: `use ${FAKE_SECRETS.openai}` }],
      seed: 'oa',
    })
    assert.equal(secret.status, 'fail_closed')
    assert.equal(secret.reason, 'secret_in_prompt')
    assertNoSecret(secret)
  })

  it('audit log is hash-chained and redacts payloads', () => {
    const log = createAuditLog()
    const a = log.append({ ts: '2026-11-29T04:24:00.000Z', actor: 'test', kind: 'client_call', payload: { authorization: FAKE_SECRETS.bearerGithub } })
    const b = log.append({ ts: '2026-11-29T04:24:01.000Z', actor: 'test', kind: 'mock', payload: { ok: true } })
    assert.equal(a.status, 'ok')
    assert.equal(b.status, 'ok')
    assert.equal(log.verifyChain().ok, true)
    assert.equal(log.list()[0].payloadRedacted.authorization, '[REDACTED]')
    assertNoSecret(log.list())
  })

  it('webhook verify rejects a missing secret and a bad signature without throwing', () => {
    const receipt = buildReceipt({
      source: 'github',
      type: 'github.push',
      ts: '2026-11-29T04:24:00.000Z',
      payload: { ref: 'refs/heads/Forge.-9' },
      secret: 'unit-test-secret',
      nonce: 'nxn_testnonce0001',
      requestId: 'w1',
      seed: 'wh',
    })
    const raw = JSON.stringify(receipt)
    const missing = verifyWebhook(raw, {}, { secret: '', now: Date.parse(receipt.ts) })
    assert.equal(missing.status, 'fail_closed')
    const bad = verifyWebhook(raw, { 'x-nx-signature': '00'.repeat(32) }, { secret: 'unit-test-secret', now: Date.parse(receipt.ts), seenNonces: new Set() })
    assert.equal(bad.status, 'fail_closed')
    const okv = verifyWebhook(raw, { 'x-nx-signature': receipt.signature.hex }, { secret: 'unit-test-secret', now: Date.parse(receipt.ts), seenNonces: new Set() })
    assert.equal(okv.status, 'ok')
    assertNoSecret(okv)
  })
})

describe('observeEnvelope', () => {
  it('records a kernel envelope into telemetry without leaking tokens', async () => {
    const tel = createTelemetry({ seed: 'obs', clock: createClock({ now: 0 }) })
    const adapter = createOpenaiAdapter({ env: {}, seed: 'obs' })
    const env = await adapter.complete({
      requestId: 'obs-1',
      model: 'gpt-4o-mini',
      messages: [{ role: 'user', content: 'ping' }],
      seed: 'obs',
    })
    const res = tel.observe(env, { source: 'openai', durationMs: 8, requestId: 'obs-1' })
    assert.equal(res.status, 'ok')
    assert.equal(res.output.classification.reason, 'mock')
    assert.equal(res.output.classification.mode, 'mock')
    assertNoSecret(tel.snapshot())
    assertNoSecret(tel.exportPrometheus())
  })
})

describe('token resolver public surface', () => {
  it('never returns the raw token from publicTokenState', () => {
    const resolved = resolveToken(FAKE_ENV, ENV.github)
    assert.equal(resolved.present, true)
    const pub = publicTokenState(resolved)
    assert.equal(pub.present, true)
    assert.equal(pub.token, undefined)
    assert.equal(JSON.stringify(pub).includes(FAKE_SECRETS.githubPatClassic), false)
    assert.equal(failClosed('denied_side_effect').operational, false)
  })
})
