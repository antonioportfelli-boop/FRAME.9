/**
 * Drift guards between the normative catalogues, the README tables, the
 * reason-code schema and the reasons the copied kernels actually emit.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { describe, test } from 'node:test'
import { ERROR_CODES, ERROR_CODE_LIST } from '../src/error-codes.mjs'
import { HTTP_REASON_RE, REASON_CODES, REASON_CODE_LIST, describeReason, isReasonCode, reasonAllowsStatus, renderReasonTable } from '../src/reason-codes.mjs'
import { pinnedRegistry } from '../src/registry.mjs'

const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
const commonDir = new URL('../_common/', import.meta.url)
const kernelSources = readdirSync(commonDir)
  .filter((f) => f.endsWith('.mjs'))
  .map((f) => readFileSync(new URL(f, commonDir), 'utf8'))
  .join('\n')

describe('reason codes', () => {
  test('README embeds the generated table verbatim', () => {
    assert.ok(readme.includes(renderReasonTable()), 'README reason table drifted; regenerate with renderReasonTable()')
  })
  test('reason-code.json enumerates exactly the catalogue', () => {
    const schema = pinnedRegistry().get('reason-code')
    assert.deepEqual(schema.anyOf[0].enum, [...REASON_CODE_LIST])
    assert.equal(schema.anyOf[1].pattern, HTTP_REASON_RE.source)
  })
  test('every literal reason emitted by the kernels is catalogued', () => {
    const literal = /(?:failClosed|rejected)\(\s*'([a-z0-9_]+)'/g
    const found = new Set()
    for (const m of kernelSources.matchAll(literal)) found.add(m[1])
    // Implicit reasons: envelope() defaults and ok()/mock.
    for (const implicit of ['ok', 'reject', 'mock', 'http_unknown']) found.add(implicit)
    assert.ok(found.size >= 10, `only found ${[...found]}`)
    for (const code of found) assert.ok(isReasonCode(code), `kernel emits uncatalogued reason ${code}`)
  })
  test('contract reasons from INTEGRATION-API.md are present', () => {
    for (const code of ['missing_token', 'denied_side_effect', 'malformed_input', 'transport_forbidden', 'http_403', 'signature_invalid', 'replay', 'timeout', 'mock']) {
      assert.equal(describeReason(code).origin, 'contract', code)
    }
  })
  test('catalogue entries are well-formed and unique', () => {
    assert.equal(new Set(REASON_CODE_LIST).size, REASON_CODE_LIST.length)
    for (const r of REASON_CODES) {
      assert.match(r.code, /^[a-z][a-z0-9_]*$/)
      assert.ok(r.statuses.length >= 1)
      assert.ok(r.statuses.every((s) => ['ok', 'reject', 'fail_closed'].includes(s)))
      assert.ok(['contract', 'kernel', 'schema'].includes(r.origin))
      assert.equal(typeof r.retry, 'boolean')
      assert.ok(r.meaning.endsWith('.'))
      assert.ok(Object.isFrozen(r))
    }
  })
  test('generic http codes', () => {
    assert.ok(isReasonCode('http_418'))
    assert.ok(!isReasonCode('http_99'))
    assert.ok(!isReasonCode('http_600'))
    assert.equal(describeReason('http_503').statuses[0], 'reject')
    assert.equal(describeReason('nope'), null)
    assert.equal(describeReason(5), null)
  })
  test('status compatibility', () => {
    assert.ok(reasonAllowsStatus('ok', 'ok'))
    assert.ok(!reasonAllowsStatus('ok', 'reject'))
    assert.ok(reasonAllowsStatus('denied_side_effect', 'fail_closed'))
    assert.ok(!reasonAllowsStatus('denied_side_effect', 'ok'))
    assert.ok(reasonAllowsStatus('http_403', 'fail_closed'))
    assert.ok(!reasonAllowsStatus('http_403', 'reject'))
    assert.ok(!reasonAllowsStatus('unknown', 'ok'))
  })
  test('envelope schema rules agree with the catalogue for ok/fail_closed pairs', () => {
    const reg = pinnedRegistry()
    for (const r of REASON_CODES) {
      for (const status of ['ok', 'reject', 'fail_closed']) {
        const env = {
          operational: false,
          status,
          action: r.code === 'denied_side_effect' ? 'deny' : 'read',
          output: null,
          receipt: null,
          reason: r.code,
          repro: { seed: '', apiVersion: 'nx-integration/v1' },
          digest: '0'.repeat(64),
        }
        const schemaOk = reg.validate('envelope', env).valid
        if (r.statuses.includes(status)) assert.ok(schemaOk, `${r.code}/${status} should validate`)
        if (status === 'ok' && !r.statuses.includes('ok')) assert.ok(!schemaOk, `${r.code}/ok must not validate`)
      }
    }
  })
})

describe('validator error codes', () => {
  test('README lists exactly the catalogued error codes', () => {
    const section = readme.split('## Validator error codes (normative)')[1].split('\n## ')[0]
    const listed = [...section.matchAll(/^\| `([a-z0-9_]+)` \|/gm)].map((m) => m[1])
    assert.deepEqual(listed, [...ERROR_CODE_LIST])
    for (const code of ERROR_CODE_LIST) assert.ok(section.includes(ERROR_CODES[code].replace(/\|/g, '\\|')), code)
  })
  test('reason and error code namespaces do not collide in meaning', () => {
    const shared = REASON_CODE_LIST.filter((c) => ERROR_CODE_LIST.includes(c))
    assert.deepEqual(shared, [])
  })
})
