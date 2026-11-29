import test from 'node:test'
import assert from 'node:assert/strict'
import { hasSecret, redactDeep, redactText, scanText, scanValue, SECRET_PATTERNS } from '../src/secrets.mjs'
import { FAKE, FAKE_KINDS } from '../fixtures/secret-shapes.mjs'

test('every fake secret shape is detected with the expected kind', () => {
  for (const [name, value] of Object.entries(FAKE)) {
    const hits = scanText(`prefix ${value} suffix`)
    assert.ok(hits.length > 0, `${name} not detected`)
    assert.ok(hits.some((h) => h.kind === FAKE_KINDS[name]), `${name} kind mismatch: ${hits.map((h) => h.kind)}`)
  }
})

test('scan results never contain the matched text', () => {
  for (const value of Object.values(FAKE)) {
    const hits = scanText(value)
    assert.ok(!JSON.stringify(hits).includes(value))
    for (const h of hits) assert.deepEqual(Object.keys(h).sort(), ['index', 'kind', 'length'])
  }
})

test('ordinary prose is not flagged', () => {
  const samples = [
    'Please summarise the sprint review.',
    'Palun tee koosoleku kokkuvõte.',
    'The task-list has sk-short and ghp_x tokens that are too short.',
    'Use bearer-style auth in the docs, value omitted.',
    'password reset flow needs a review',
  ]
  for (const s of samples) assert.equal(scanText(s).length, 0, s)
})

test('kernel catch-all is conservative: any "Bearer <word>" is treated as secret-shaped', () => {
  const hits = scanText('Use Bearer auth here')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].kind, 'kernel_pattern')
})

test('scanValue reports JSON paths including keys', () => {
  const hits = scanValue({ a: [{ b: `x ${FAKE.github}` }], [FAKE.openai]: 1 })
  const paths = hits.map((h) => h.path)
  assert.ok(paths.includes('$.a[0].b'))
  assert.ok(paths.includes('${key}'))
})

test('scanValue stops at depth 32 without throwing', () => {
  let v = { leaf: FAKE.openai }
  for (let i = 0; i < 50; i += 1) v = { n: v }
  assert.doesNotThrow(() => scanValue(v))
  assert.equal(scanValue(v).length, 0)
})

test('redactText replaces secrets with typed placeholders', () => {
  const out = redactText(`token ${FAKE.openai} and ${FAKE.netlify}`)
  assert.ok(!out.includes(FAKE.openai))
  assert.ok(!out.includes(FAKE.netlify))
  assert.match(out, /\[REDACTED:openai_key\]/)
  assert.match(out, /\[REDACTED:netlify_token\]/)
})

test('redactDeep redacts secret-named keys and nested strings, keeps structure', () => {
  const input = { apiKey: 'abc', nested: { list: [FAKE.bearer, 'ok'] }, count: 3, authorization: 12 }
  const out = redactDeep(input)
  assert.equal(out.apiKey, '[REDACTED]')
  assert.equal(out.authorization, '[REDACTED]')
  assert.equal(out.count, 3)
  assert.equal(out.nested.list[1], 'ok')
  assert.ok(!JSON.stringify(out).includes(FAKE.bearer))
})

test('redactDeep leaves non-string values under secret keys as structure', () => {
  assert.deepEqual(redactDeep({ tokens: { prompt: 3 } }), { tokens: { prompt: 3 } })
})

test('hasSecret is false for non-strings and empty input', () => {
  for (const v of [null, undefined, 0, true, '', [], {}]) assert.equal(hasSecret(v), false)
})

test('pattern list is frozen and every regex is global', () => {
  assert.ok(Object.isFrozen(SECRET_PATTERNS))
  for (const p of SECRET_PATTERNS) assert.ok(p.re.flags.includes('g'), p.kind)
})
