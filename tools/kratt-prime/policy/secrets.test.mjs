import test from 'node:test'
import assert from 'node:assert/strict'
import { containsSecrets, findSecrets, isSecretKey, isSecretValue, redact, REDACTED } from './secrets.mjs'

test('secret key names match typical casings and compound suffixes', () => {
  for (const key of ['token', 'TOKEN', 'apiKey', 'api_key', 'api-key', 'password', 'secret', 'bearer', 'accessToken', 'client_secret']) {
    assert.equal(isSecretKey(key), true, key)
  }
  for (const key of ['action', 'agentId', 'offline', 'note', 'requestId']) {
    assert.equal(isSecretKey(key), false, key)
  }
})

test('secret values match ghp_, sk-, xox, and bearer prefixes', () => {
  assert.equal(isSecretValue('ghp_notareal'), true)
  assert.equal(isSecretValue('sk-notareal'), true)
  assert.equal(isSecretValue('xoxb-notareal'), true)
  assert.equal(isSecretValue('Bearer abc'), true)
  assert.equal(isSecretValue('offline-run'), false)
  assert.equal(isSecretValue(''), false)
})

test('redact replaces secret keys and values and leaves ordinary fields intact', () => {
  const redacted = redact({
    action: 'run',
    apiKey: 'sk-example',
    note: 'ghp_notareal',
    nested: { password: 'hunter2', ok: true },
  })
  assert.equal(redacted.action, 'run')
  assert.equal(redacted.apiKey, REDACTED)
  assert.equal(redacted.note, REDACTED)
  assert.equal(redacted.nested.password, REDACTED)
  assert.equal(redacted.nested.ok, true)
  assert.equal(JSON.stringify(redacted).includes('sk-'), false)
  assert.equal(JSON.stringify(redacted).includes('hunter2'), false)
})

test('findSecrets and containsSecrets walk nested keys', () => {
  const found = findSecrets({ a: { access_token: 'x' }, b: ['ok', 'xox-test'] })
  assert.equal(found.found, true)
  assert.equal(containsSecrets({ action: 'run' }), false)
})
