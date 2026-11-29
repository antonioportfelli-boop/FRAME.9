import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  createErrorList,
  isAbbrevSha,
  isBranchName,
  isCommitSha,
  isDeployContext,
  isDeployState,
  isGithubLogin,
  isIsoTimestamp,
  isModelId,
  isNetlifyAppUrl,
  isNetlifyObjectId,
  isNetlifySiteId,
  isNetlifySiteName,
  isPublicHttpUrl,
  isRepoName,
  parseRepoRef,
  repoKey,
  shaMatchesPrefix,
} from '../src/validate.mjs'

test('isCommitSha accepts exactly 40 lowercase hex', () => {
  assert.equal(isCommitSha('1ca4dcb99a5823253bb34a09db3c82607c3ce1ed'), true)
  assert.equal(isCommitSha('1CA4DCB99A5823253BB34A09DB3C82607C3CE1ED'), false)
  assert.equal(isCommitSha('1ca4dcb'), false)
  assert.equal(isCommitSha('1ca4dcb99a5823253bb34a09db3c82607c3ce1ed0'), false)
  assert.equal(isCommitSha('g'.repeat(40)), false)
  assert.equal(isCommitSha(null), false)
  assert.equal(isCommitSha(12345), false)
})

test('isAbbrevSha and shaMatchesPrefix', () => {
  assert.equal(isAbbrevSha('1ca4dcb'), true)
  assert.equal(isAbbrevSha('1ca4dc'), false)
  assert.equal(shaMatchesPrefix('1ca4dcb99a5823253bb34a09db3c82607c3ce1ed', '1ca4dcb'), true)
  assert.equal(shaMatchesPrefix('1ca4dcb99a5823253bb34a09db3c82607c3ce1ed', '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed'), true)
  assert.equal(shaMatchesPrefix('1ca4dcb99a5823253bb34a09db3c82607c3ce1ed', '2ca4dcb'), false)
  assert.equal(shaMatchesPrefix('short', '1ca4dcb'), false)
})

test('isGithubLogin follows GitHub login rules', () => {
  for (const good of ['antonioportfelli-boop', '3XTRINITY-CORPORATION-AND-SOFTWARE', 'a', 'a1-b2']) assert.equal(isGithubLogin(good), true, good)
  for (const bad of ['', '-lead', 'trail-', 'dou--ble', 'has space', 'x'.repeat(40), 'under_score', null]) {
    assert.equal(isGithubLogin(bad), false, String(bad))
  }
})

test('isRepoName accepts surveyed names and rejects path tricks', () => {
  for (const good of [
    'FRAME.9',
    'KRATT-PRIME',
    'Frame-3.9-Main-Hub',
    'STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-',
    'ETHER.-NET9',
    'main',
    'AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm',
  ]) {
    assert.equal(isRepoName(good), true, good)
  }
  for (const bad of ['', '.', '..', 'a/b', 'name.git', 'sp ace', 'x'.repeat(101), undefined]) assert.equal(isRepoName(bad), false, String(bad))
})

test('isBranchName applies git check-ref-format rules', () => {
  for (const good of ['main', 'Forge.-9', 'feat/nx-bridge-catalog', 'release/v1.2', 'a-b_c']) assert.equal(isBranchName(good), true, good)
  for (const bad of [
    '',
    '@',
    '-x',
    '/x',
    'x/',
    'x.',
    'a..b',
    'a//b',
    'a@{b',
    'has space',
    'til~de',
    'car^et',
    'co:lon',
    'que?ry',
    'st*ar',
    'br[acket',
    'back\\slash',
    'dir/.hidden',
    'x.lock',
    'dir/x.lock',
    'x'.repeat(256),
    42,
  ]) {
    assert.equal(isBranchName(bad), false, String(bad))
  }
})

test('Netlify id validators', () => {
  assert.equal(isNetlifySiteId('f07f0144-9ba2-40b2-a151-840932c4142f'), true)
  assert.equal(isNetlifySiteId('F07F0144-9BA2-40B2-A151-840932C4142F'), false)
  assert.equal(isNetlifySiteId('f07f0144-9ba2-40b2-a151'), false)
  assert.equal(isNetlifyObjectId('6ab86a657189d8ae2f4df66f'), true)
  assert.equal(isNetlifyObjectId('6aab12175fc98a1f679e1853'), true)
  assert.equal(isNetlifyObjectId('6ab86a657189d8ae2f4df66'), false)
  assert.equal(isNetlifySiteName('apex-offer-desk'), true)
  assert.equal(isNetlifySiteName('Apex'), false)
  assert.equal(isNetlifySiteName('-apex'), false)
  assert.equal(isNetlifySiteName('apex-'), false)
})

test('deploy states and contexts', () => {
  assert.equal(isDeployState('ready'), true)
  assert.equal(isDeployState('error'), true)
  assert.equal(isDeployState('READY'), false)
  assert.equal(isDeployState('live'), false)
  assert.equal(isDeployContext('deploy-preview'), true)
  assert.equal(isDeployContext('production'), true)
  assert.equal(isDeployContext('branch'), true)
  assert.equal(isDeployContext('preview'), false)
})

test('isModelId', () => {
  for (const good of ['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'o4-mini']) assert.equal(isModelId(good), true, good)
  for (const bad of ['', 'GPT-4o', '-x', 'gpt 4', 'x'.repeat(65), null]) assert.equal(isModelId(bad), false, String(bad))
})

test('isIsoTimestamp requires a zone', () => {
  assert.equal(isIsoTimestamp('2026-11-29T06:18:00+02:00'), true)
  assert.equal(isIsoTimestamp('2026-11-29T04:18:00Z'), true)
  assert.equal(isIsoTimestamp('2026-11-29T04:18:00.123Z'), true)
  assert.equal(isIsoTimestamp('2026-11-29T04:18'), false)
  assert.equal(isIsoTimestamp('2026-11-29'), false)
  assert.equal(isIsoTimestamp('2026-13-40T99:99:00Z'), false)
  assert.equal(isIsoTimestamp('yesterday'), false)
})

test('isPublicHttpUrl rejects credentials, queries, fragments and other schemes', () => {
  assert.equal(isPublicHttpUrl('http://apex-offer-desk.netlify.app'), true)
  assert.equal(isPublicHttpUrl('https://example.com/path'), true)
  assert.equal(isPublicHttpUrl('https://user:pw@example.com'), false)
  assert.equal(isPublicHttpUrl('https://example.com/?token=x'), false)
  assert.equal(isPublicHttpUrl('https://example.com/#frag'), false)
  assert.equal(isPublicHttpUrl('ftp://example.com'), false)
  assert.equal(isPublicHttpUrl('javascript:alert(1)'), false)
  assert.equal(isPublicHttpUrl('not a url'), false)
  assert.equal(isPublicHttpUrl(`https://example.com/${'a'.repeat(2100)}`), false)
})

test('isNetlifyAppUrl only matches *.netlify.app hosts', () => {
  assert.equal(isNetlifyAppUrl('http://kratt-fabric.netlify.app'), true)
  assert.equal(isNetlifyAppUrl('https://deploy-preview-3--apex-offer-desk.netlify.app'), true)
  assert.equal(isNetlifyAppUrl('https://netlify.app.evil.example'), false)
  assert.equal(isNetlifyAppUrl('https://example.com'), false)
})

test('parseRepoRef accepts owner/name, URLs and SSH remotes', () => {
  const expected = { owner: 'antonioportfelli-boop', name: 'FRAME.9', fullName: 'antonioportfelli-boop/FRAME.9' }
  for (const input of [
    'antonioportfelli-boop/FRAME.9',
    ' antonioportfelli-boop/FRAME.9 ',
    'antonioportfelli-boop/FRAME.9.git',
    'https://github.com/antonioportfelli-boop/FRAME.9',
    'https://github.com/antonioportfelli-boop/FRAME.9.git',
    'https://github.com/antonioportfelli-boop/FRAME.9/',
    'git@github.com:antonioportfelli-boop/FRAME.9.git',
  ]) {
    assert.deepEqual({ ...parseRepoRef(input) }, expected, input)
  }
  for (const bad of ['', 'FRAME.9', 'a/b/c', 'https://gitlab.com/a/b', 'https://user:pw@github.com/a/b', 'https://github.com/a', '-bad/name', null, {}]) {
    assert.equal(parseRepoRef(bad), null, String(bad))
  }
})

test('repoKey is case-insensitive', () => {
  assert.equal(repoKey('antonioportfelli-boop/FRAME.9'), 'antonioportfelli-boop/frame.9')
  assert.equal(repoKey('ANTONIOPORTFELLI-BOOP/frame.9'), 'antonioportfelli-boop/frame.9')
  assert.equal(repoKey('nope'), null)
})

test('createErrorList collects prefixed errors', () => {
  const list = createErrorList('repos[0]')
  assert.equal(list.ok, true)
  assert.equal(list.require(true, 'a', 'x', 'm'), true)
  assert.equal(list.require(false, 'b', 'format', 'bad b'), false)
  list.add('c', 'enum', 'bad c')
  assert.equal(list.ok, false)
  assert.deepEqual(
    list.errors.map((e) => `${e.field}:${e.code}`),
    ['repos[0].b:format', 'repos[0].c:enum'],
  )
  assert.ok(Object.isFrozen(list.errors[0]))
})
