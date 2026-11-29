import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  REDACTED,
  CIRCULAR,
  DEPTH_MARKER,
  redact,
  redactString,
  findSecretRanges,
  isSecretKey,
  isSecretLike,
  isBase64ishSecret,
  shannonEntropy,
  scanSerialized,
  VALUE_RULES,
} from '../src/redaction.mjs'
import { canonicalize, containsSecretShape } from '../_common/integration-api.mjs'
import { createPrng, ALNUM } from '../_common/prng.mjs'

// Synthetic secret-shaped values are assembled at runtime from a seeded PRNG so no
// credential-looking literal is committed to the repository.
const prng = createPrng('redaction-unit')
const tail = (n = 24) => prng.chars(ALNUM, n - 3) + 'Zq7'

test('key-name scrubbing covers the frozen contract regex and compact variants', () => {
  const keys = [
    'token',
    'access_token',
    'X-GitHub-Token',
    'client_secret',
    'Authorization',
    'proxy-authorization',
    'password',
    'api_key',
    'api-key',
    'apiKey',
    'X-API-KEY',
    'cookie',
    'Set-Cookie',
    'privateKey',
    'private.key',
    'aws_access_key_id',
    'credentials',
    'sessionId',
    'passphrase',
    'pwd',
    'auth',
    'jwt',
  ]
  for (const k of keys) assert.equal(isSecretKey(k), true, k)
})

test('key-name scrubbing folds homoglyphs, fullwidth and zero-width in key names', () => {
  assert.equal(isSecretKey('tоken'), true) // Cyrillic о
  assert.equal(isSecretKey('ｔｏｋｅｎ'), true) // fullwidth
  assert.equal(isSecretKey('pass\u200bword'), true) // zero-width space
  assert.equal(isSecretKey('ΑPI_KEY'), true) // Greek capital alpha
  assert.equal(isSecretKey('Ꭺuthorization'), true) // Cherokee A
})

test('ordinary keys are not treated as secrets', () => {
  for (const k of ['author', 'repo', 'siteId', 'requestId', 'operation', 'status', 'keyboard', 'monkey', 'path', 'name', 'value', 'deployId']) {
    assert.equal(isSecretKey(k), false, k)
  }
  assert.equal(isSecretKey(''), false)
  assert.equal(isSecretKey(42), false)
})

test('every value rule fires on a synthetic sample', () => {
  const t = tail()
  const samples = {
    pem_private_key: `-----BEGIN RSA PRIVATE KEY-----\n${t}\n-----END RSA PRIVATE KEY-----`,
    openai_key: `key is sk-${t} ok`,
    github_token: `ghp_${t}`,
    github_pat: `github_pat_${t}_${t}`,
    netlify_token: `nfp_${t}`,
    slack_token: `xoxb-${t}`,
    aws_access_key: `AKIA${'ABCDEFGHIJKLMNOP'}`,
    jwt: `eyJ${t}.eyJ${t}.${t}`,
    auth_scheme: `Bearer ${t}`,
    url_userinfo: `https://user:${t}@example.invalid/path`,
    query_credential: `https://example.invalid/cb?access_token=${t}&x=1`,
    header_line: `Accept: */*\nAuthorization: token ${t}\nX: y`,
  }
  for (const rule of VALUE_RULES) {
    const sample = samples[rule.name]
    assert.ok(sample, `sample for ${rule.name}`)
    const ranges = findSecretRanges(sample)
    assert.ok(ranges.length > 0, `${rule.name} found nothing`)
    assert.ok(ranges.some((r) => r.rules.includes(rule.name)), `${rule.name} not attributed: ${JSON.stringify(ranges)}`)
  }
})

test('redactString keeps surrounding text and cuts only the credential', () => {
  const t = tail()
  assert.equal(redactString(`before ghp_${t} after`).value, `before ${REDACTED} after`)
  assert.equal(redactString(`https://user:${t}@host.invalid/x`).value, `https://${REDACTED}@host.invalid/x`)
  assert.equal(redactString(`/cb?code=${t}&state=abc`).value, `/cb?code=${REDACTED}&state=abc`)
  assert.equal(redactString(`Cookie: sid=${t}`).value, `Cookie: ${REDACTED}`)
  const r = redactString('nothing secret here')
  assert.equal(r.value, 'nothing secret here')
  assert.deepEqual(r.rules, [])
})

test('homoglyph, fullwidth and zero-width prefixed tokens are redacted in place', () => {
  const t = tail()
  const variants = [
    `ghр_${t}`, // Cyrillic er
    `ｇｈｐ＿${t}`, // fullwidth
    `g\u200bh\u200dp_${t}`, // zero-width inside prefix
    `ѕk-${t}`, // Cyrillic dze
    `ѕк-proj-${t}`, // Cyrillic dze + ka
    `nf\u00adp_${t}`, // soft hyphen
    `Вearer ${t}`, // Cyrillic Ve
    `github‗pat_${t}`, // double low line folds to underscore
    `g̀hp_${t}`, // combining grave accent
  ]
  for (const v of variants) {
    const out = redactString(`x ${v} y`).value
    assert.ok(!out.includes(t), `tail leaked for ${JSON.stringify(v)} -> ${out}`)
    assert.ok(out.startsWith('x '), out)
    assert.ok(out.endsWith(' y'), out)
  }
})

test('base64-ish high-entropy runs are redacted; hex digests, SHAs and UUIDs are not', () => {
  const opaque = prng.chars(ALNUM, 45) + 'Qq7'
  assert.equal(isBase64ishSecret(opaque), true)
  assert.equal(redactString(`token=${opaque}`).value.includes(opaque), false)
  const sha256 = 'f'.repeat(16) + '0123456789abcdef'.repeat(3)
  const sha1 = '0123456789abcdef0123456789abcdef01234567'
  const uuid = '1082c1a5-9e71-43ca-a70d-cf4c1c30c942'
  for (const keep of [sha256, sha1, uuid, '6b09b607805084bf9ffa1a49']) {
    assert.equal(isBase64ishSecret(keep), false, keep)
    assert.equal(redactString(`id ${keep}`).value, `id ${keep}`)
  }
  assert.equal(isBase64ishSecret('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaA1'), false, 'low entropy')
  assert.equal(isBase64ishSecret('/repos/antonioportfelli-boop/frame9/actions/runs/12345'), false)
  assert.equal(isBase64ishSecret('short9Aa'), false)
})

test('shannonEntropy behaves at the edges', () => {
  assert.equal(shannonEntropy(''), 0)
  assert.equal(shannonEntropy('aaaa'), 0)
  assert.equal(shannonEntropy('ab'), 1)
  assert.ok(Math.abs(shannonEntropy('abcd') - 2) < 1e-9)
  assert.equal(shannonEntropy(null), 0)
})

test('nested arrays and objects are walked to the configured depth', () => {
  const t = tail()
  const input = { a: [[{ b: [`ghp_${t}`, { c: [[`sk-${t}`]] }] }]], ok: [1, 2, 'three'] }
  const { value, redactions } = redact(input)
  const c = canonicalize(value)
  assert.ok(!c.includes(t))
  assert.deepEqual(value.ok, [1, 2, 'three'])
  assert.deepEqual(
    redactions.map((r) => r.path),
    ['/a/0/0/b/0', '/a/0/0/b/1/c/0/0'],
  )
})

test('header maps: pairs, records, Map and Headers-like objects', () => {
  const t = tail()
  const pairs = [
    ['Authorization', `Bearer ${t}`],
    ['Accept', 'application/json'],
    ['X-Api-Key', t],
  ]
  const records = [
    { name: 'Cookie', value: `sid=${t}` },
    { name: 'User-Agent', value: 'nx-bridge' },
  ]
  const map = new Map([
    ['x-netlify-token', t],
    ['etag', 'W/"1"'],
  ])
  const headersLike = {
    _h: [
      ['authorization', `token ${t}`],
      ['content-type', 'text/plain'],
    ],
    entries() {
      return this._h[Symbol.iterator]()
    },
    get(k) {
      return this._h.find(([n]) => n === k)?.[1]
    },
    has(k) {
      return this._h.some(([n]) => n === k)
    },
  }
  const { value } = redact({ pairs, records, map, headersLike })
  assert.deepEqual(value.pairs[0], ['Authorization', REDACTED])
  assert.deepEqual(value.pairs[1], ['Accept', 'application/json'])
  assert.deepEqual(value.pairs[2], ['X-Api-Key', REDACTED])
  assert.deepEqual(value.records[0], { name: 'Cookie', value: REDACTED })
  assert.deepEqual(value.records[1], { name: 'User-Agent', value: 'nx-bridge' })
  assert.deepEqual(value.map, { 'x-netlify-token': REDACTED, etag: 'W/"1"' })
  assert.deepEqual(value.headersLike, { authorization: REDACTED, 'content-type': 'text/plain' })
  assert.ok(!canonicalize(value).includes(t))
})

test('keys that themselves contain a secret value are renamed', () => {
  const t = tail()
  const { value, redactions } = redact({ [`ghp_${t}`]: 'x', normal: 1 })
  const keys = Object.keys(value)
  assert.ok(keys.includes('[REDACTED_KEY_1]'))
  assert.ok(keys.includes('normal'))
  assert.ok(!canonicalize(value).includes(t))
  assert.ok(redactions.some((r) => r.rule === 'secret_key_name'))
})

test('cycles, depth limit, binary, dates, bigint, functions and errors', () => {
  const cyc = { name: 'loop' }
  cyc.self = cyc
  const deep = {}
  let cur = deep
  for (let i = 0; i < 40; i++) {
    cur.next = {}
    cur = cur.next
  }
  const t = tail()
  const { value, truncated } = redact({
    cyc,
    deep,
    bin: new Uint8Array([1, 2, 3]),
    buf: new ArrayBuffer(8),
    when: new Date('2026-11-29T00:00:00.000Z'),
    bad: new Date('nope'),
    big: 10n ** 20n,
    fn: () => 1,
    sym: Symbol('s'),
    undef: undefined,
    nan: NaN,
    inf: Infinity,
    err: new Error(`failed with ghp_${t}`),
    set: new Set(['a', `sk-${t}`]),
    re: /abc/g,
  })
  assert.equal(value.cyc.self, CIRCULAR)
  assert.equal(truncated, true)
  let d = value.deep
  let depth = 1
  while (d && typeof d === 'object') {
    d = d.next
    depth++
  }
  assert.equal(d, DEPTH_MARKER)
  assert.ok(depth <= 33)
  assert.equal(value.bin, '[BINARY:3]')
  assert.equal(value.buf, '[BINARY:8]')
  assert.equal(value.when, '2026-11-29T00:00:00.000Z')
  assert.equal(value.bad, null)
  assert.equal(value.big, '100000000000000000000')
  assert.equal('fn' in value, false)
  assert.equal('sym' in value, false)
  assert.equal('undef' in value, false)
  assert.equal(value.nan, null)
  assert.equal(value.inf, null)
  assert.deepEqual(value.err, { name: 'Error', message: `failed with ${REDACTED}` })
  assert.deepEqual(value.set, ['a', REDACTED])
  assert.equal(value.re, '/abc/g')
})

test('shared (non-cyclic) references are not reported as cycles', () => {
  const shared = { v: 1 }
  const { value } = redact({ a: shared, b: shared, list: [shared, shared] })
  assert.deepEqual(value, { a: { v: 1 }, b: { v: 1 }, list: [{ v: 1 }, { v: 1 }] })
})

test('limits: long strings, long arrays and many keys are truncated, never dropped silently', () => {
  const long = 'x'.repeat(10000)
  const arr = Array.from({ length: 1205 }, (_, i) => i)
  const many = Object.fromEntries(Array.from({ length: 1003 }, (_, i) => [`k${i}`, i]))
  const { value, truncated } = redact({ long, arr, many })
  assert.equal(truncated, true)
  assert.ok(value.long.endsWith('…[TRUNCATED 1808]'))
  assert.equal(value.arr.length, 1001)
  assert.equal(value.arr[1000], '[TRUNCATED_ITEMS 205]')
  assert.equal(value.many['[TRUNCATED_KEYS]'], 3)
})

test('redaction happens before truncation so a token straddling the cut is still removed', () => {
  const t = tail(40)
  const s = `${'y'.repeat(8180)} ghp_${t}`
  const { value } = redact({ s })
  assert.ok(!value.s.includes(t.slice(0, 8)))
  assert.ok(value.s.endsWith(REDACTED))
})

test('input is never mutated and the result is detached', () => {
  const t = tail()
  const input = { headers: { authorization: `Bearer ${t}` }, list: [`ghp_${t}`] }
  const snapshot = JSON.stringify(input)
  const { value } = redact(input)
  assert.equal(JSON.stringify(input), snapshot)
  value.list.push('mutated')
  assert.equal(input.list.length, 1)
})

test('top-level primitives and odd inputs never throw', () => {
  assert.equal(redact(null).value, null)
  assert.equal(redact(undefined).value, null)
  assert.equal(redact(5).value, 5)
  assert.equal(redact('plain').value, 'plain')
  const hostile = new Proxy(
    {},
    {
      ownKeys() {
        throw new Error('boom')
      },
    },
  )
  assert.equal(redact({ hostile }).value.hostile, '[UNREADABLE]')
})

test('kernel containsSecretShape agrees the redacted output is clean', () => {
  const t = tail()
  const { value } = redact({ a: `sk-${t}`, b: `Bearer ${t}`, c: `github_pat_${t}`, d: `nf_${t}` })
  assert.equal(containsSecretShape(value), false)
  assert.equal(isSecretLike(canonicalize(value)), false)
})

test('scanSerialized reports positions and rule names but never the matched text', () => {
  const t = tail()
  const s = canonicalize({ a: `ghp_${t}` })
  const found = scanSerialized(s)
  assert.equal(found.length, 1)
  assert.deepEqual(Object.keys(found[0]).sort(), ['end', 'rules', 'start'])
  assert.deepEqual(found[0].rules, ['github_token'])
  assert.deepEqual(scanSerialized(42), [])
})

test('words that merely contain a prefix are not redacted', () => {
  for (const s of ['task-force-12345678', 'desk-reservation-001', 'conf_value_123456789', 'skip-this-123456', 'high_score_ghp']) {
    assert.equal(redactString(s).value, s, s)
  }
})

test('redaction is idempotent and its output never re-triggers the scanner', () => {
  const t = tail()
  const input = {
    url: `https://example.invalid/cb?token=${t}&a=1`,
    header: `Authorization: Bearer ${t}`,
    [`ghp_${t}`]: 1,
    pair: ['x-meta', `nfp_${t}`],
  }
  const once = redact(input).value
  const twice = redact(once).value
  assert.deepEqual(twice, once)
  assert.deepEqual(scanSerialized(canonicalize(once)), [])
})
