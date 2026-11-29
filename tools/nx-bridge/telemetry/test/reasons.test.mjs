import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { REASON_CODES, REASON_DOCS, normalizeReason, classifyReason, reasonFromHttpStatus, allReasonDocs, documentReason, defaultStatusForReason } from '../reason-codes.mjs'
import { classifyCall } from '../taxonomy/classify.mjs'
import { classifyError, errorClassForReason, isRetryable } from '../taxonomy/errors.mjs'
import { reasonsByClass } from '../taxonomy/reasons.mjs'

describe('reason taxonomy', () => {
  it('documents every reason code and classifies it', () => {
    const docs = allReasonDocs()
    assert.equal(docs.length, REASON_CODES.length)
    for (const code of REASON_CODES) {
      assert.equal(typeof REASON_DOCS[code], 'string')
      assert.ok(REASON_DOCS[code].length > 8)
      assert.equal(typeof classifyReason(code), 'string')
      assert.equal(typeof documentReason(code), 'string')
      assert.ok(['ok', 'reject', 'fail_closed'].includes(defaultStatusForReason(code)))
    }
    assert.equal(normalizeReason('http_403'), 'http_403')
    assert.equal(normalizeReason('not-a-reason'), 'other')
    assert.equal(reasonFromHttpStatus(403), 'http_403')
    assert.equal(reasonFromHttpStatus(418), 'http_unknown')
  })

  it('classifyCall fills mode and result class', () => {
    const mock = classifyCall({ source: 'openai', action: 'complete', reason: 'mock' })
    assert.equal(mock.status, 'ok')
    assert.equal(mock.mode, 'mock')
    assert.equal(mock.resultClass, 'mock')
    const deny = classifyCall({ source: 'netlify', action: 'deny', reason: 'denied_side_effect' })
    assert.equal(deny.mode, 'denied')
    assert.equal(deny.valid, true)
    const bad = classifyCall({ source: 'nope', action: 'read' })
    assert.equal(bad.valid, false)
  })

  it('error classes mark 429 as retryable and 403 as permission', () => {
    assert.equal(errorClassForReason('http_403'), 'permission')
    assert.equal(isRetryable({ reason: 'http_429' }), true)
    assert.equal(isRetryable({ reason: 'http_403' }), false)
    assert.equal(classifyError({ httpStatus: 404 }).class, 'not_found')
    const groups = reasonsByClass()
    assert.ok(groups.fail_closed.includes('http_403'))
    assert.ok(groups.mock.includes('mock'))
  })
})
