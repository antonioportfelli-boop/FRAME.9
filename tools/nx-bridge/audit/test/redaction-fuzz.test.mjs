/**
 * Deterministic seeded fuzzing: secrets of every family and Unicode variant are
 * hidden in random nested payloads (values, sentences, header pairs, header lines,
 * URLs, keys, Maps, deep arrays). The property under test is the lane's acceptance
 * criterion: no secret tail ever appears in canonicalize(entry).
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canonicalize, containsSecretShape } from '../_common/integration-api.mjs'
import { redact } from '../src/redaction.mjs'
import { createPrng, generateSecret, generateOpaqueToken, generateJwt } from './fixtures/secret-generators.mjs'
import { makeService } from './fixtures/builders.mjs'

const WORDS = ['deploy', 'preview', 'ready', 'branch', 'Forge.-9', 'state', 'commit', 'review', 'site', 'build', 'merge', 'log']
const SAFE_HEADER_NAMES = ['x-trace', 'x-meta', 'x-note', 'via', 'x-forwarded-for']

function anySecret(prng) {
  const r = prng.next()
  if (r < 0.75) return generateSecret(prng)
  if (r < 0.88) return generateOpaqueToken(prng)
  return generateJwt(prng)
}

function sentence(prng, secret) {
  const before = Array.from({ length: prng.int(0, 4) }, () => prng.pick(WORDS)).join(' ')
  const after = Array.from({ length: prng.int(0, 4) }, () => prng.pick(WORDS)).join(' ')
  const sepL = prng.pick([' ', ': ', '(', '"', '\n', '=', ' -> '])
  const sepR = prng.pick([' ', ')', '"', '\n', ', ', '.'])
  return `${before}${sepL}${secret.text}${sepR}${after}`
}

/** Place one secret somewhere new in `root`. Returns the secret. */
function plant(prng, root) {
  const secret = anySecret(prng)
  const where = prng.int(0, 9)
  const name = `${prng.pick(WORDS).replace(/[^a-z]/gi, '')}${prng.int(0, 999)}`
  switch (where) {
    case 0:
      root[name] = secret.text
      break
    case 1:
      root[name] = sentence(prng, secret)
      break
    case 2:
      root.headers = root.headers ?? []
      root.headers.push([prng.pick(SAFE_HEADER_NAMES), secret.text])
      break
    case 3:
      root.rawHeaders = `${root.rawHeaders ?? 'Accept: */*'}\n${prng.pick(['Authorization', 'Cookie', 'X-Api-Key', 'Private-Token'])}: ${secret.text}`
      break
    case 4:
      root.url = `https://example.invalid/hook?${prng.pick(['access_token', 'token', 'key', 'sig', 'code'])}=${secret.text}&state=${prng.int(0, 9)}`
      break
    case 5:
      root[secret.text] = prng.pick(WORDS)
      break
    case 6: {
      let node = root
      const depth = prng.int(1, 12)
      for (let i = 0; i < depth; i++) {
        const next = prng.bool() ? [] : {}
        if (Array.isArray(node)) node.push(next)
        else node[`n${i}`] = next
        node = next
      }
      if (Array.isArray(node)) node.push(secret.text)
      else node.leaf = sentence(prng, secret)
      break
    }
    case 7:
      root.list = root.list ?? []
      root.list.push([prng.int(0, 9), [secret.text, prng.pick(WORDS)]])
      break
    case 8:
      root.records = root.records ?? []
      root.records.push({ name: prng.pick(SAFE_HEADER_NAMES), value: secret.text })
      break
    default:
      root.userinfo = `https://${prng.pick(WORDS).replace(/[^a-z]/gi, '')}:${secret.tail}@example.invalid/`
      break
  }
  return secret
}

function buildPayload(prng) {
  const root = { note: prng.pick(WORDS), n: prng.int(0, 1e6), ok: prng.bool() }
  const secrets = []
  const count = prng.int(1, 6)
  for (let i = 0; i < count; i++) secrets.push(plant(prng, root))
  return { root, secrets }
}

function assertNoTails(serialized, secrets, context) {
  for (const s of secrets) {
    assert.ok(!serialized.includes(s.tail), `${context}: tail of ${s.family}/${s.variant} leaked`)
  }
}

for (const seed of ['nx-l01-fuzz-a', 'nx-l01-fuzz-b', 'nx-l01-fuzz-c', 'nx-l01-fuzz-d']) {
  test(`redact(): 600 seeded payloads never leak a secret tail [${seed}]`, () => {
    const prng = createPrng(seed)
    const families = new Set()
    const variants = new Set()
    for (let i = 0; i < 600; i++) {
      const { root, secrets } = buildPayload(prng)
      for (const s of secrets) {
        families.add(s.family)
        variants.add(s.variant)
      }
      const { value } = redact(root)
      const c = canonicalize(value)
      assertNoTails(c, secrets, `${seed}#${i}`)
      assert.equal(containsSecretShape(value), false, `${seed}#${i}: kernel scanner still sees a secret shape`)
    }
    // The generator must actually exercise every family and variant.
    assert.ok(families.size >= 10, `families covered: ${[...families]}`)
    assert.ok(variants.size >= 6, `variants covered: ${[...variants]}`)
  })
}

test('service.append(): 250 seeded payloads, canonicalize(entry) never contains a secret tail', async () => {
  const prng = createPrng('nx-l01-fuzz-service')
  const service = makeService()
  for (let i = 0; i < 250; i++) {
    const { root, secrets } = buildPayload(prng)
    const res = await service.append({
      kind: 'client_call',
      actor: 'fuzz',
      requestId: `fuzz-${i}`,
      payload: { source: 'github', operation: 'repos.get', ...root },
    })
    assert.equal(res.status, 'ok', `#${i}: ${res.reason} ${JSON.stringify(res.output)}`)
    assertNoTails(canonicalize(res.output.entry), secrets, `entry#${i}`)
    assertNoTails(canonicalize(res), secrets, `envelope#${i}`)
  }
  const v = await service.verify()
  assert.equal(v.status, 'ok')
  assert.equal(v.output.length, 250)
})

test('fuzz is deterministic: same seed yields byte-identical redacted output', () => {
  const run = () => {
    const prng = createPrng('determinism')
    const out = []
    for (let i = 0; i < 50; i++) out.push(canonicalize(redact(buildPayload(prng).root).value))
    return out.join('\n')
  }
  assert.equal(run(), run())
})

test('secret-named keys hide their value whatever its shape (numbers, objects, arrays)', () => {
  const prng = createPrng('secret-keys')
  for (let i = 0; i < 200; i++) {
    const key = prng.pick(['token', 'apiKey', 'client_secret', 'Authorization', 'set-cookie', 'pass\u200bword', 'ｔｏｋｅｎ'])
    const inner = prng.pick([prng.int(0, 1e9), { nested: prng.chars('abcdef', 12) }, [prng.chars('xyz', 9)], prng.chars('mnop', 20)])
    const { value } = redact({ wrapper: { [key]: inner } })
    assert.equal(value.wrapper[key], '[REDACTED]')
  }
})
