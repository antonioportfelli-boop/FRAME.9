/**
 * Static and runtime safety checks for the lane:
 *  - no network, child-process, eval or process.env use in shipped modules,
 *  - no imports outside this lane tree (no sibling nx-bridge lanes, no kratt-prime),
 *  - no secret-shaped material in any file of the lane,
 *  - a full run under a fetch tripwire performs zero network attempts,
 *  - a token present in an injected env is never echoed.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { SECRET_VALUE_RE } from '../_common/integration-api.mjs'
import { createGithubClient } from '../_common/github-client.mjs'
import { createOrchestrator } from '../src/orchestrator.mjs'
import { installNetworkTripwire, createGithubTransport } from '../src/transports.mjs'
import { createReceiptFactory } from '../fixtures/receipts.mjs'
import { fixtureTransports } from '../fixtures/routes.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) out.push(...walk(p))
    else out.push(p)
  }
  return out
}

const FILES = walk(ROOT).filter((p) => /\.(mjs|md)$/.test(p))
const SHIPPED = FILES.filter((p) => /\/(src|_common)\/.+\.mjs$/.test(p) || p.endsWith('/index.mjs'))

function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
}

test('the lane tree contains source, tests, fixtures and docs', () => {
  const rel = FILES.map((p) => relative(ROOT, p))
  assert.ok(rel.includes('README.md'))
  assert.ok(rel.includes('index.mjs'))
  assert.ok(rel.filter((p) => p.startsWith('src/')).length >= 15)
  assert.ok(rel.filter((p) => p.startsWith('test/')).length >= 15)
  assert.ok(rel.filter((p) => p.startsWith('_common/')).length === 6)
})

test('shipped modules do not use the network, child processes, eval or process.env', () => {
  const banned = [
    [/\bfetch\s*\(/, 'fetch('],
    [/\bprocess\.env\b/, 'process.env'],
    [/node:child_process|['"]child_process['"]/, 'child_process'],
    [/\beval\s*\(/, 'eval('],
    [/new\s+Function\s*\(/, 'new Function('],
    [/node:https?['"]|['"]https?['"]/, 'http module'],
    [/node:net['"]|node:dgram['"]/, 'socket module'],
    [/XMLHttpRequest|WebSocket/, 'browser network'],
  ]
  for (const file of SHIPPED) {
    const src = stripComments(readFileSync(file, 'utf8'))
    for (const [re, label] of banned) assert.equal(re.test(src), false, `${relative(ROOT, file)} uses ${label}`)
  }
})

test('shipped modules do not write to the filesystem', () => {
  for (const file of SHIPPED) {
    const src = stripComments(readFileSync(file, 'utf8'))
    assert.equal(/node:fs|['"]fs['"]/.test(src), false, relative(ROOT, file))
  }
})

test('all relative imports stay inside the lane tree', () => {
  const importRe = /(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/g
  for (const file of FILES.filter((p) => p.endsWith('.mjs'))) {
    const src = readFileSync(file, 'utf8')
    for (const m of src.matchAll(importRe)) {
      const spec = m[1]
      if (spec.startsWith('node:')) continue
      assert.ok(spec.startsWith('.'), `${relative(ROOT, file)} imports bare ${spec}`)
      const target = resolve(dirname(file), spec)
      assert.ok(target.startsWith(ROOT + '/'), `${relative(ROOT, file)} escapes the lane via ${spec}`)
      assert.ok(!/kratt-prime/.test(target), `${relative(ROOT, file)} imports kratt-prime`)
    }
  }
})

test('no secret-shaped strings in any lane file', () => {
  for (const file of FILES) {
    const src = readFileSync(file, 'utf8')
    SECRET_VALUE_RE.lastIndex = 0
    // Test inputs that prove redaction use obviously fake values and live only in test/.
    // `Bearer ${...}` is header construction from a resolved token, not a literal secret.
    const hits = (src.match(SECRET_VALUE_RE) ?? []).filter((h) => !file.includes('/test/') && !h.includes('${'))
    assert.deepEqual(hits, [], relative(ROOT, file))
  }
})

test('client kernels default to an empty env (no implicit process.env)', () => {
  for (const name of ['github-client.mjs', 'netlify-client.mjs', 'openai-adapter.mjs']) {
    const src = readFileSync(join(ROOT, '_common', name), 'utf8')
    assert.match(src, /env = \{\}/, name)
  }
})

test('a full mixed run under a fetch tripwire makes zero network attempts', async () => {
  const tw = installNetworkTripwire()
  try {
    const f = createReceiptFactory({ seed: 'tripwire' })
    const o = createOrchestrator({ seed: 'tripwire', transports: fixtureTransports() })
    for (const r of [f.pullRequest(), f.push(), f.workflowRun(), f.deployPreview(), f.productionDeploy(), f.completion(), f.deny(), f.heartbeat()]) o.ingestReceipt(r)
    await o.run()
    const bare = createOrchestrator({ seed: 'tripwire-bare' })
    bare.ingestReceipt(f.pullRequest({ number: 51 }))
    await bare.run()
    assert.equal(tw.attempts(), 0)
  } finally {
    tw.restore()
  }
})

test('an injected token is fingerprinted, never echoed in results or recorded calls', async () => {
  const fake = 'ghp_FAKEFAKEFAKEFAKEFAKE1234'
  const t = createGithubTransport({ 'GET /rate_limit': { status: 200, body: { echo: fake } } })
  const gh = createGithubClient({ env: { GITHUB_TOKEN: fake }, transport: t })
  assert.equal(gh.token.present, true)
  assert.match(gh.token.fingerprint, /^[0-9a-f]{12}$/)
  const r = await gh.rateLimit()
  const all = JSON.stringify({ r, token: gh.token, calls: t.calls() })
  assert.ok(!all.includes(fake))
})

test('the orchestrator ignores ambient env tokens entirely', async () => {
  const saved = process.env.GITHUB_TOKEN
  process.env.GITHUB_TOKEN = 'ghp_AMBIENTAMBIENTAMBIENT99'
  try {
    const o = createOrchestrator({ seed: 'ambient', transports: fixtureTransports() })
    assert.equal(o.clients.github.token.present, false)
    assert.equal(o.clients.netlify.token.present, false)
    assert.equal(o.clients.openai.token.present, false)
  } finally {
    if (saved === undefined) delete process.env.GITHUB_TOKEN
    else process.env.GITHUB_TOKEN = saved
  }
})
