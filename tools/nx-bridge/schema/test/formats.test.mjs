import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { FORMATS, FORMAT_NAMES, checkFormat, isDate, isDateTime, isGitRef, isHostname, isIpv4, isSha256Hex, isUri, isUriReference, isUuid } from '../src/formats.mjs'

describe('date-time (RFC 3339)', () => {
  const good = ['2026-11-29T06:24:00Z', '2026-11-29T06:24:00.123Z', '2026-11-29t06:24:00z', '2026-11-29T06:24:00+02:00', '2024-02-29T00:00:00Z', '2016-12-31T23:59:60Z', '2017-01-01T01:59:60+02:00', '2026-11-29T06:24:00.123456789-05:30']
  const bad = ['2026-11-29', '2026-11-29 06:24:00Z', '2026-13-01T00:00:00Z', '2026-02-29T00:00:00Z', '2026-04-31T00:00:00Z', '2026-11-29T24:00:00Z', '2026-11-29T06:60:00Z', '2026-11-29T06:24:00', '2026-11-29T12:00:60Z', '2026-11-29T06:24:00+24:00', '2026-11-29T06:24:00.Z', '', 'now']
  for (const s of good) test(`accepts ${s}`, () => assert.equal(isDateTime(s), true))
  for (const s of bad) test(`rejects ${JSON.stringify(s)}`, () => assert.equal(isDateTime(s), false))
  test('rejects non-strings', () => {
    assert.equal(isDateTime(0), false)
    assert.equal(isDateTime(null), false)
  })
  test('century leap rules', () => {
    assert.equal(isDate('2000-02-29'), true)
    assert.equal(isDate('1900-02-29'), false)
    assert.equal(isDate('2026-11-31'), false)
  })
})

describe('uuid', () => {
  test('accepts RFC 4122/9562 variants and nil', () => {
    for (const s of ['1082c1a5-9e71-43ca-a70d-cf4c1c30c942', '72d3162e-cc78-11e3-81ab-4c9367dc0958', '0190f1c2-5d6e-7a8b-9c0d-1e2f3a4b5c6d', '00000000-0000-0000-0000-000000000000', 'F07F0144-9BA2-40B2-A151-840932C4142F']) {
      assert.equal(isUuid(s), true, s)
    }
  })
  test('rejects malformed', () => {
    for (const s of ['1082c1a59e7143caa70dcf4c1c30c942', '1082c1a5-9e71-03ca-a70d-cf4c1c30c942', '1082c1a5-9e71-43ca-c70d-cf4c1c30c942', '{1082c1a5-9e71-43ca-a70d-cf4c1c30c942}', '1082c1a5-9e71-43ca-a70d-cf4c1c30c94g']) {
      assert.equal(isUuid(s), false, s)
    }
  })
})

describe('sha256-hex', () => {
  test('exactly 64 lower-case hex', () => {
    assert.equal(isSha256Hex('a'.repeat(64)), true)
    assert.equal(isSha256Hex('A'.repeat(64)), false)
    assert.equal(isSha256Hex('a'.repeat(63)), false)
    assert.equal(isSha256Hex('a'.repeat(65)), false)
    assert.equal(isSha256Hex(`${'a'.repeat(63)}g`), false)
  })
})

describe('uri', () => {
  test('accepts absolute URIs', () => {
    for (const s of ['http://kratt-fabric.netlify.app', 'https://api.github.com/repos/a/b?page=2#x', 'urn:isbn:0451450523', 'mailto:ops@example.org', 'https://nx-bridge.invalid/schema/v1/envelope.json', 'https://example.org/%20space']) {
      assert.equal(isUri(s), true, s)
    }
  })
  test('rejects relative, whitespace, control, raw unicode and bad escapes', () => {
    for (const s of ['/relative/path', 'kratt-fabric.netlify.app', 'http://a b.com', 'http://x.com/\n', 'https://ex\u00e4mple.org', 'https://example.org/%zz', 'http://', '1http://x', '']) {
      assert.equal(isUri(s), false, JSON.stringify(s))
    }
  })
  test('uri-reference accepts relative', () => {
    assert.equal(isUriReference('child.json#leaf'), true)
    assert.equal(isUriReference(''), true)
    assert.equal(isUriReference('#/a'), true)
    assert.equal(isUriReference('a b'), false)
  })
})

describe('hostname / ipv4', () => {
  test('hostnames', () => {
    assert.equal(isHostname('kratt-fabric.netlify.app'), true)
    assert.equal(isHostname('localhost'), true)
    assert.equal(isHostname('example.org.'), true)
    assert.equal(isHostname('-bad.example'), false)
    assert.equal(isHostname('bad-.example'), false)
    assert.equal(isHostname('a..b'), false)
    assert.equal(isHostname(`${'a'.repeat(64)}.com`), false)
    assert.equal(isHostname('a'.repeat(254)), false)
  })
  test('ipv4 without leading zeros', () => {
    assert.equal(isIpv4('192.168.0.1'), true)
    assert.equal(isIpv4('256.0.0.1'), false)
    assert.equal(isIpv4('01.2.3.4'), false)
    assert.equal(isIpv4('1.2.3'), false)
  })
})

describe('git-ref', () => {
  test('accepts fully-qualified heads/tags/pull refs', () => {
    for (const s of ['refs/heads/Forge.-9', 'refs/heads/feat/nx-bridge-schema', 'refs/tags/v1.0.0', 'refs/pull/49/head']) assert.equal(isGitRef(s), true, s)
  })
  test('rejects check-ref-format violations', () => {
    for (const s of ['Forge.-9', 'refs/heads/', 'refs/heads/a..b', 'refs/heads/a b', 'refs/heads/a~1', 'refs/heads/a^', 'refs/heads/a:b', 'refs/heads/a?', 'refs/heads/a*', 'refs/heads/a[', 'refs/heads/a\\b', 'refs/heads/.hidden', 'refs/heads/x.lock', 'refs/heads/x.', 'refs/heads/a@{1}', 'refs/heads//a', 'refs/remotes/origin/main']) {
      assert.equal(isGitRef(s), false, s)
    }
  })
})

describe('nx formats', () => {
  test('receipt ids, nonces, slugs, deploy ids, fingerprints, git shas', () => {
    assert.equal(FORMATS['nx-receipt-id']('nxr_0123456789abcdef0123456789abcdef'), true)
    assert.equal(FORMATS['nx-receipt-id']('1082c1a5-9e71-43ca-a70d-cf4c1c30c942'), true)
    assert.equal(FORMATS['nx-receipt-id']('nxr_XYZ'), false)
    assert.equal(FORMATS['nx-nonce']('nxn_0123456789abcdef'), true)
    assert.equal(FORMATS['nx-nonce']('nxr_0123456789abcdef'), false)
    assert.equal(FORMATS['repo-slug']('antonioportfelli-boop/FRAME.9'), true)
    assert.equal(FORMATS['repo-slug']('3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-'), true)
    assert.equal(FORMATS['repo-slug']('a/b/c'), false)
    assert.equal(FORMATS['repo-slug']('-a/b'), false)
    assert.equal(FORMATS['repo-slug']('a/..'), false)
    assert.equal(FORMATS['netlify-deploy-id']('6b09b607805084bf9ffa1a49'), true)
    assert.equal(FORMATS['netlify-deploy-id']('6b09b607805084bf9ffa1a4'), false)
    assert.equal(FORMATS['token-fingerprint']('0123456789ab'), true)
    assert.equal(FORMATS['token-fingerprint']('0123456789abc'), false)
    assert.equal(FORMATS['git-sha']('1ca4dcb99a5823253bb34a09db3c82607c3ce1ed'), true)
    assert.equal(FORMATS['git-sha']('1ca4dcb'), false)
  })
  test('regex and json-pointer formats', () => {
    assert.equal(FORMATS.regex('^a+$'), true)
    assert.equal(FORMATS.regex('('), false)
    assert.equal(FORMATS['json-pointer']('/a/~0b/~1c'), true)
    assert.equal(FORMATS['json-pointer']('/a~2'), false)
    assert.equal(FORMATS['json-pointer']('a'), false)
  })
})

describe('checkFormat', () => {
  test('reports unknown formats instead of passing them', () => {
    assert.deepEqual(checkFormat('nope', 'x'), { known: false, valid: false })
    assert.deepEqual(checkFormat('uuid', 'x'), { known: true, valid: false })
  })
  test('extra formats override and extend', () => {
    assert.deepEqual(checkFormat('uuid', 'x', { uuid: () => true }), { known: true, valid: true })
    assert.deepEqual(checkFormat('shout', 'AB', { shout: (s) => s === s.toUpperCase() }), { known: true, valid: true })
  })
  test('every documented format name is registered and pure', () => {
    for (const name of FORMAT_NAMES) {
      assert.equal(typeof FORMATS[name], 'function')
      assert.equal(FORMATS[name](undefined), false, name)
      assert.equal(FORMATS[name]({}), false, name)
    }
    assert.ok(Object.isFrozen(FORMATS))
  })
})
