import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createTelemetry, createClock } from '../index.mjs'
import { scanSecrets, containsSecret, redactAll, scrubOrReplace } from '../redaction.mjs'
import { publicHeaders } from '../headers.mjs'
import { DIRTY_HEADERS, DIRTY_ATTRIBUTES, FAKE_SECRETS, secretValues } from '../fixtures/tokens.mjs'
import { SAMPLE_CALLS, callsWithDirtyHeaders } from '../fixtures/calls.mjs'
import { renderPrometheus } from '../exporters/prometheus.mjs'

function assertClean(label, value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  for (const secret of secretValues()) {
    assert.equal(text.includes(secret), false, `${label} leaked ${secret.slice(0, 8)}...`)
  }
  assert.equal(containsSecret(value), false, `${label} still matches a secret shape`)
  const scan = scanSecrets(value)
  assert.equal(scan.ok, true, `${label} scan hits: ${JSON.stringify(scan.hits)}`)
}

describe('redaction primitives', () => {
  it('redacts secret-shaped values and forbidden keys', () => {
    const dirty = {
      authorization: FAKE_SECRETS.bearerGithub,
      note: `token ${FAKE_SECRETS.openai}`,
      nested: { apiKey: FAKE_SECRETS.netlifyPat, ok: 'fine' },
    }
    const clean = redactAll(dirty)
    assert.equal(clean.authorization, '[REDACTED]')
    assert.equal(clean.nested.apiKey, '[REDACTED]')
    assert.equal(clean.nested.ok, 'fine')
    assert.match(clean.note, /\[REDACTED\]/)
    assertClean('redactAll', clean)
  })

  it('scrubOrReplace replaces any residual secret shape', () => {
    const residual = scrubOrReplace({ text: FAKE_SECRETS.githubFineGrained })
    assertClean('scrub', residual)
  })
})

describe('header capture', () => {
  it('drops Authorization and other blocked headers, keeps rate-limit', () => {
    const pub = publicHeaders(DIRTY_HEADERS)
    assert.equal(pub.authorization, undefined)
    assert.equal(pub['x-api-key'], undefined)
    assert.equal(pub.cookie, undefined)
    assert.equal(pub['set-cookie'], undefined)
    assert.equal(pub['x-netlify-token'], undefined)
    assert.equal(pub['x-github-token'], undefined)
    assert.equal(pub['openai-api-key'], undefined)
    assert.equal(pub['x-ratelimit-remaining'], '4992')
    assert.equal(pub['x-ratelimit-limit'], '5000')
    assert.equal(pub.etag, '"abc123"')
    assertClean('publicHeaders', pub)
  })
})

describe('tokens never reach exported series', () => {
  it('keeps secrets out of prometheus, jsonl, memory, spans, and events', () => {
    const tel = createTelemetry({ seed: 'token-proof', clock: createClock({ now: 0 }) })
    const dirtyCalls = callsWithDirtyHeaders(DIRTY_HEADERS)
    for (const call of dirtyCalls) {
      const res = tel.record({
        ...call,
        attributes: DIRTY_ATTRIBUTES,
        token: FAKE_SECRETS.githubPatClassic,
        apiKey: FAKE_SECRETS.openai,
        authorization: FAKE_SECRETS.bearerGithub,
      })
      assert.equal(res.status, 'ok')
      assertClean('record output', res)
    }

    const snap = tel.snapshot()
    assertClean('snapshot', snap)
    assertClean('spans', snap.spans)
    assertClean('events', snap.events)

    const text = tel.exportPrometheus()
    assertClean('prometheus', text)
    assert.equal(renderPrometheus(snap.metrics), text)

    const jsonl = tel.exportJsonl()
    assert.equal(jsonl.status, 'ok')
    assertClean('jsonl result', jsonl)
    assertClean('jsonl text', tel.jsonlSink.text())

    const mem = tel.exportMemory()
    assert.equal(mem.status, 'ok')
    assertClean('memory result', mem)

    const verify = tel.verifyExports()
    assert.equal(verify.status, 'ok', JSON.stringify(verify))
  })

  it('does not echo a secret that appears only in a raw header map on one call', () => {
    const tel = createTelemetry({ seed: 'one-header', clock: createClock() })
    tel.record({
      source: 'github',
      action: 'read',
      status: 'ok',
      reason: 'ok',
      repo: 'antonioportfelli-boop/FRAME.9',
      durationMs: 9,
      headers: {
        Authorization: FAKE_SECRETS.bearerGithub,
        'X-Api-Key': FAKE_SECRETS.openai,
        'x-ratelimit-remaining': '12',
      },
    })
    assertClean('prometheus one-header', tel.exportPrometheus())
    assertClean('snapshot one-header', tel.snapshot())
    const gauge = tel.snapshot().metrics
    void gauge
    assert.match(tel.exportPrometheus(), /nx_bridge_ratelimit_remaining\{source="github"\} 12/)
  })
})
