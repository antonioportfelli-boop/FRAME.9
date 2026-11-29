import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DENIED_SIDE_EFFECTS } from '../_common/integration-api.mjs'
import { pushPayload } from '../fixtures/github.mjs'
import { makeHarness } from '../fixtures/harness.mjs'
import { heartbeat } from '../fixtures/nx.mjs'
import { syntheticSecret, syntheticWhsec } from '../src/mock-emitter.mjs'
import { httpStatusFor, isKnownReason, REASON_CODES, REASONS, statusFor } from '../src/reasons.mjs'
import { createSecretTable, MIN_SECRET_LENGTH } from '../src/secrets.mjs'
import { classifySideEffect, findSideEffectRequest, requestSideEffect, SIDE_EFFECT_ALIASES } from '../src/side-effects.mjs'

describe('side-effect API always denies', () => {
  for (const name of DENIED_SIDE_EFFECTS) {
    it(`requestSideEffect(${name}) -> reject denied_side_effect`, () => {
      const r = requestSideEffect(name, { humanApproved: true, requestId: 'r', seed: 's' })
      assert.equal(r.status, 'reject')
      assert.equal(r.reason, 'denied_side_effect')
      assert.equal(r.action, 'deny')
      assert.equal(r.operational, false)
      assert.equal(r.output.humanApproved, true)
      assert.equal(r.output.operational, false)
    })
  }

  it('aliases resolve to canonical denied side effects', () => {
    for (const [alias, canonical] of Object.entries(SIDE_EFFECT_ALIASES)) {
      assert.equal(classifySideEffect(alias), canonical)
      assert.ok(DENIED_SIDE_EFFECTS.includes(canonical), canonical)
    }
  })

  it('classification is case- and whitespace-insensitive', () => {
    assert.equal(classifySideEffect('  DEPLOY '), 'deploy')
    assert.equal(classifySideEffect('Force-Push'), 'force_push')
  })

  it('unknown or non-string requests are malformed, not silently allowed', () => {
    assert.equal(requestSideEffect('make_coffee').reason, 'malformed_input')
    assert.equal(requestSideEffect(42).status, 'fail_closed')
    assert.equal(classifySideEffect(null), null)
  })

  it('findSideEffectRequest inspects only top-level control fields', () => {
    assert.deepEqual(findSideEffectRequest({ requestedAction: 'merge' }), { field: 'requestedAction', sideEffect: 'merge' })
    assert.deepEqual(findSideEffectRequest({ operational: true }), { field: 'operational', sideEffect: 'enable_integration' })
    assert.equal(findSideEffectRequest({ operational: false }), null)
    assert.equal(findSideEffectRequest({ nested: { requestedAction: 'merge' } }), null)
    assert.equal(findSideEffectRequest([]), null)
    assert.equal(findSideEffectRequest(null), null)
  })

  it('a GitHub push that smuggles a merge request is receipted as nx.deny', () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload({ requestedAction: 'merge', humanApproved: true }) })
    const r = h.handler.handle(d.raw, d.headers)
    assert.equal(r.reason, 'denied_side_effect')
    assert.equal(r.receipt.type, 'nx.deny')
    assert.equal(r.receipt.source, 'github')
    assert.equal(r.receipt.payloadRedacted.deniedFrom, 'github.push')
    assert.equal(r.receipt.payloadRedacted.sideEffect, 'merge')
  })

  it('a heartbeat asking to go operational is denied even with humanApproved', () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat({ operational: true, humanApproved: true }) })
    const r = h.handler.handle(d.raw, d.headers)
    assert.equal(r.reason, 'denied_side_effect')
    assert.equal(r.output.sideEffect, 'enable_integration')
  })
})

describe('reason catalogue', () => {
  it('every reason has a status, http code and summary', () => {
    for (const code of REASON_CODES) {
      const r = REASONS[code]
      assert.ok(['ok', 'reject', 'fail_closed'].includes(r.status), code)
      assert.ok(Number.isInteger(r.http) && r.http >= 200 && r.http < 600, code)
      assert.ok(r.summary.length > 10, code)
    }
  })

  it('includes every contract reason that applies to webhooks', () => {
    for (const code of ['missing_token', 'denied_side_effect', 'malformed_input', 'signature_invalid', 'replay']) assert.ok(isKnownReason(code), code)
  })

  it('security failures fail closed', () => {
    for (const code of ['signature_invalid', 'signature_downgrade', 'replay', 'missing_token', 'duplicate_key', 'prototype_key', 'header_duplicate', 'nonce_store_full', 'internal_error']) {
      assert.equal(statusFor(code), 'fail_closed', code)
    }
  })

  it('only ok maps to status ok', () => {
    assert.deepEqual(
      REASON_CODES.filter((c) => statusFor(c) === 'ok'),
      ['ok'],
    )
  })

  it('unknown reasons fail closed with 500', () => {
    assert.equal(statusFor('nope'), 'fail_closed')
    assert.equal(httpStatusFor('nope'), 500)
    assert.equal(isKnownReason('toString'), false)
    assert.equal(isKnownReason(undefined), false)
  })

  it('README documents every reason code', async () => {
    const { readFile } = await import('node:fs/promises')
    const doc = await readFile(new URL('../docs/REASON-CODES.md', import.meta.url), 'utf8')
    for (const code of REASON_CODES) assert.ok(doc.includes(`\`${code}\``), code)
  })
})

describe('secret table', () => {
  it('explicit secrets win and short ones are ignored', () => {
    const t = createSecretTable({ secrets: { github: syntheticSecret('g'), nx: 'short' }, receiptSecret: syntheticSecret('r') })
    assert.equal(t.get('github'), syntheticSecret('g'))
    assert.equal(t.get('nx'), null)
    assert.equal(t.receipt(), syntheticSecret('r'))
    assert.equal(MIN_SECRET_LENGTH, 16)
  })

  it('env object fills gaps through the token resolver', () => {
    const shared = syntheticSecret('env')
    const t = createSecretTable({ secrets: { openai: syntheticWhsec('o') }, env: { NX_WEBHOOK_SECRET: `  ${shared}  ` } })
    assert.equal(t.get('openai'), syntheticWhsec('o'))
    assert.equal(t.get('nx'), shared)
    assert.equal(t.receipt(), shared)
  })

  it('never reads process.env implicitly', () => {
    const before = process.env.NX_WEBHOOK_SECRET
    process.env.NX_WEBHOOK_SECRET = syntheticSecret('ambient')
    try {
      const t = createSecretTable({})
      assert.equal(t.get('nx'), null)
      assert.equal(t.describe().env.present, false)
    } finally {
      if (before === undefined) delete process.env.NX_WEBHOOK_SECRET
      else process.env.NX_WEBHOOK_SECRET = before
    }
  })

  it('describe() exposes presence, origin and fingerprints only', () => {
    const t = createSecretTable({ secrets: { github: syntheticSecret('g') } })
    const d = t.describe()
    assert.equal(d.github.present, true)
    assert.equal(d.github.origin, 'explicit')
    assert.match(d.github.fingerprint, /^[0-9a-f]{12}$/)
    assert.equal(d.netlify.present, false)
    assert.equal(JSON.stringify(d).includes(syntheticSecret('g')), false)
  })

  it('unknown sources have no secret', () => {
    assert.equal(createSecretTable({ secrets: { gitlab: syntheticSecret('x') } }).get('gitlab'), null)
    assert.equal(createSecretTable({}).get('__proto__'), null)
  })

  it('synthetic secrets are deterministic and labelled test-only', () => {
    assert.equal(syntheticSecret('a'), syntheticSecret('a'))
    assert.notEqual(syntheticSecret('a'), syntheticSecret('b'))
    assert.match(syntheticSecret('a'), /^test-only-[0-9a-f]{40}$/)
    assert.match(syntheticWhsec('a'), /^whsec_[A-Za-z0-9+/]+=*$/)
  })
})
