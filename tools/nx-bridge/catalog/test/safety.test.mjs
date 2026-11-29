/**
 * Lane safety checks: no network, no env reads, no child processes, no eval,
 * no filesystem writes in catalog modules; every reason code is documented;
 * the copied kernels are byte-identical to the frozen nx-integration/v1 copies.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { REASON_CODES, REASON_CODE_LIST, describeReason, isKnownReason, reasonSeverity } from '../src/reason-codes.mjs'
import { createCatalogService, DENIED_METHODS } from '../src/catalog.mjs'
import { createOpenaiAdapter } from '../_common/openai-adapter.mjs'
import { sha256Hex } from '../_common/integration-api.mjs'
import { fixedClock, withFetchTripwire } from './helpers.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const srcFiles = readdirSync(join(root, 'src')).filter((f) => f.endsWith('.mjs'))
const read = (rel) => readFileSync(join(root, rel), 'utf8')

test('catalog modules contain no network, env, process, eval or fs-write calls', () => {
  const forbidden = [
    [/\bfetch\s*\(/, 'fetch('],
    [/process\.env/, 'process.env'],
    [/child_process/, 'child_process'],
    [/\beval\s*\(/, 'eval('],
    [/new\s+Function\s*\(/, 'new Function('],
    [/from\s+['"]node:(fs|net|http|https|dgram|tls|child_process)['"]/, 'node I/O import'],
    [/\bXMLHttpRequest\b|\bWebSocket\b/, 'browser network API'],
  ]
  for (const file of [...srcFiles.map((f) => `src/${f}`), 'index.mjs', 'fixtures/survey-2026-11-29.mjs']) {
    const text = read(file)
    for (const [re, label] of forbidden) assert.equal(re.test(text), false, `${file} contains ${label}`)
  }
})

test('fixtures and sources contain no secret-shaped literals', () => {
  const secretish = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|gho_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|nfp_[A-Za-z0-9]{8,})/
  for (const file of [...srcFiles.map((f) => `src/${f}`), 'fixtures/survey-2026-11-29.mjs']) {
    assert.equal(secretish.test(read(file)), false, file)
  }
})

/** sha256 of the frozen nx-integration/v1 kernels as copied on 2026-11-29. */
const KERNEL_SHA256 = {
  'audit-log.mjs': '8e563e28603e53ea8d9ebdd2c47df0fc77e36ce50cb3a45b5d6ea73c07088df3',
  'github-client.mjs': '0c13c8f683ea1e9e2e88a6f6a3bae4bd5e88e2cf5384947fb9cc3f19922c6134',
  'integration-api.mjs': '47190aa3c9a839f9438648786f49bfcca6267fafc078307eb71b7359f2c9b3d8',
  'netlify-client.mjs': 'b2bc8a4fc3ab21cbd8650d726dc1e00cb608b4faf0fedd185b34c0510f3dc97d',
  'openai-adapter.mjs': 'b4c90a686c45e175a5a2114920aa994f7b9cfa4520144bf9539aca4b2660e8e4',
  'webhook-receipt.mjs': '71420a75968c113922462be7ddb1a48b8ade065246fbae9f59ae03bc57ab7e52',
}

test('copied kernels are unmodified frozen copies', () => {
  const files = readdirSync(join(root, '_common')).sort()
  assert.deepEqual(files, Object.keys(KERNEL_SHA256).sort())
  for (const f of files) assert.equal(sha256Hex(read(`_common/${f}`)), KERNEL_SHA256[f], f)
})

test('reason code table is well-formed', () => {
  assert.equal(REASON_CODE_LIST.length, new Set(REASON_CODE_LIST).size)
  for (const code of REASON_CODE_LIST) {
    const d = describeReason(code)
    assert.equal(d.code, code)
    assert.ok(['info', 'warn', 'reject', 'fail_closed'].includes(d.severity), code)
    assert.ok(d.description.length > 10, code)
    assert.equal(typeof d.inherited, 'boolean')
  }
  assert.ok(Object.isFrozen(REASON_CODES.ok))
  assert.equal(isKnownReason('nope'), false)
  assert.equal(isKnownReason(undefined), false)
  assert.equal(reasonSeverity('denied_side_effect'), 'fail_closed')
  assert.equal(reasonSeverity('production_target_conflict'), 'warn')
  assert.equal(reasonSeverity('nope'), null)
})

test('every reason code is documented in the README', () => {
  const readme = read('README.md')
  for (const code of REASON_CODE_LIST) assert.ok(readme.includes(`\`${code}\``), `README missing ${code}`)
})

test('every denied method is documented in the README', () => {
  const readme = read('README.md')
  for (const method of Object.keys(DENIED_METHODS)) assert.ok(readme.includes(`\`${method}\``), `README missing ${method}`)
})

test('reason strings used in source are all known codes', () => {
  const used = new Set()
  const patterns = [/(?:failClosed|rejected|result|outcome|decision)\(\s*(?:false,\s*|true,\s*)?'([a-z0-9_]+)'/g, /reason:\s*'([a-z0-9_]+)'/g]
  for (const f of srcFiles) {
    const text = read(`src/${f}`)
    for (const re of patterns) for (const m of text.matchAll(re)) used.add(m[1])
  }
  assert.ok(used.size > 20)
  for (const code of used) assert.ok(isKnownReason(code), `undocumented reason ${code}`)
})

test('a full service session makes zero fetch calls', async () => {
  const tripped = await withFetchTripwire(async () => {
    const c = createCatalogService({ seed: 'net', clock: fixedClock() })
    c.status()
    c.search('kind:repo')
    c.integrity()
    c.exportJson()
    c.preview({ repo: '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK', prNumber: 1 })
    for (const m of Object.keys(DENIED_METHODS)) c[m]({ humanApproved: true })
    await c.ask(createOpenaiAdapter({ env: {} }), { question: 'ping' })
    await c.refreshGithub(null, { surveyedAt: '2026-11-29T07:00:00+02:00' })
  })
  assert.equal(tripped, 0)
})

test('operational stays false on every envelope', async () => {
  const c = createCatalogService({ seed: 'op', clock: fixedClock() })
  const envs = [c.status(), c.setOperational({ value: true, humanApproved: true }), c.enableIntegration({ humanApproved: true }), c.enableAutoDeploy()]
  for (const env of envs) assert.equal(env.operational, false)
  assert.equal(c.operational, false)
  assert.equal(c.status().output.operational, false)
})
