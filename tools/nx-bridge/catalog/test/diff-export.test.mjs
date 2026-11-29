import { test } from 'node:test'
import assert from 'node:assert/strict'
import { diffRecord, diffStates, flatten, formatDiff, touchesPolicy } from '../src/diff.mjs'
import { EXPORT_FORMAT, exportCatalog, importCatalog, toJson, toMarkdownTable } from '../src/export.mjs'
import { planSnapshot, SNAPSHOT_FORMAT } from '../src/snapshot.mjs'
import { recordsDigest } from '../src/catalog-state.mjs'
import { canonicalize, sha256Hex } from '../_common/integration-api.mjs'
import { LATER_TS, SHA_A, editableSnapshot, surveyState } from './helpers.mjs'

const state = surveyState()

function mergeInto(base, parts, extra = {}) {
  const res = planSnapshot(base, { format: SNAPSHOT_FORMAT, snapshotId: 'm', surveyedAt: LATER_TS, mode: 'merge', ...parts, ...extra })
  assert.ok(res.ok, JSON.stringify(res.errors))
  return res.state
}

test('flatten nests with dots and keeps arrays whole', () => {
  assert.deepEqual(flatten({ a: 1, b: { c: 2, d: { e: [1, 2] } }, f: {} }), { a: 1, 'b.c': 2, 'b.d.e': [1, 2], f: {} })
})

test('diffRecord lists changed paths and treats missing == null', () => {
  const changes = diffRecord({ a: 1, b: { c: 2 }, n: null }, { a: 1, b: { c: 3 }, x: 'new' })
  assert.deepEqual(changes.map((c) => `${c.path}:${c.before}->${c.after}`), ['b.c:2->3', 'x:null->new'])
  assert.deepEqual(diffRecord({ wt: null }, { wt: { branch: 'm' } }).map((c) => c.path), ['wt.branch'])
})

test('diff of a state with itself is empty and same', () => {
  const d = diffStates(state, state)
  assert.equal(d.same, true)
  assert.deepEqual({ ...d.summary }, { added: 0, removed: 0, changed: 0, unchanged: 23 })
  assert.deepEqual(formatDiff(d), [])
  assert.equal(touchesPolicy(d), false)
})

test('diff reports added, removed and changed records', () => {
  const apex = editableSnapshot().repos.find((r) => r.name === 'APEX-OFFER-DESK')
  const next = mergeInto(
    state,
    {
      repos: [
        { ...apex, notes: 'changed' },
        { owner: 'antonioportfelli-boop', name: 'brand-new', wave: 'out_of_wave' },
      ],
    },
    { remove: ['repo:antonioportfelli-boop/jubilant-space-meme'] },
  )
  const d = diffStates(state, next)
  assert.equal(d.same, false)
  assert.deepEqual(d.added.map((a) => a.id), ['repo:antonioportfelli-boop/brand-new'])
  assert.deepEqual(d.removed.map((a) => a.id), ['repo:antonioportfelli-boop/jubilant-space-meme'])
  assert.deepEqual(d.changed.map((c) => c.id), ['repo:3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK'])
  assert.deepEqual(d.changed[0].fields.map((f) => f.path), ['notes'])
  assert.deepEqual(formatDiff(d), [
    '+ repo:antonioportfelli-boop/brand-new',
    '- repo:antonioportfelli-boop/jubilant-space-meme',
    '~ repo:3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK notes "Head at Node 22 PR #2. Bound to the apex-offer-desk Netlify site (preview metadata only)." -> "changed"',
  ])
  assert.equal(touchesPolicy(d), true, 'removing a repo is policy-relevant')
})

test('touchesPolicy detects work-target moves but not note edits', () => {
  const apex = editableSnapshot().repos.find((r) => r.name === 'APEX-OFFER-DESK')
  const notes = diffStates(state, mergeInto(state, { repos: [{ ...apex, notes: 'n' }] }))
  assert.equal(touchesPolicy(notes), false)
  const moved = diffStates(state, mergeInto(state, { repos: [{ ...apex, defaultHeadSha: SHA_A, workTarget: { branch: 'main', sha: SHA_A } }] }))
  assert.equal(touchesPolicy(moved), true)
  assert.ok(formatDiff(moved).some((l) => l.includes('workTarget.sha')))
})

test('formatDiff truncates long field lists and tolerates junk', () => {
  const d = { added: [], removed: [], changed: [{ id: 'x', fields: Array.from({ length: 5 }, (_, i) => ({ path: `p${i}`, before: i, after: i + 1 })) }] }
  const lines = formatDiff(d, { maxFieldsPerRecord: 2 })
  assert.deepEqual(lines, ['~ x p0 0 -> 1', '~ x p1 1 -> 2', '~ x (+3 more fields)'])
  assert.deepEqual(formatDiff(null), [])
})

test('exportCatalog produces a verifiable, frozen document', () => {
  const doc = exportCatalog(state, { catalogVersion: 3 })
  assert.equal(doc.format, EXPORT_FORMAT)
  assert.equal(doc.apiVersion, 'nx-integration/v1')
  assert.equal(doc.operational, false)
  assert.equal(doc.catalogVersion, 3)
  assert.equal(doc.recordsDigest, recordsDigest(state))
  assert.deepEqual({ ...doc.counts }, { repos: 13, sites: 3, models: 4, bindings: 3, total: 23 })
  const { documentDigest, ...rest } = doc
  assert.equal(documentDigest, sha256Hex(canonicalize(rest)))
  assert.ok(Object.isFrozen(doc.records.repos[0]))
  assert.equal(exportCatalog(state, { catalogVersion: -1 }).catalogVersion, 1)
})

test('toJson is byte-stable and key-sorted', () => {
  const a = toJson(exportCatalog(state))
  const b = toJson(exportCatalog(surveyState()))
  assert.equal(a, b)
  assert.ok(a.endsWith('\n'))
  const compact = toJson(exportCatalog(state), { pretty: false })
  assert.ok(!compact.includes('\n'))
  const keys = Object.keys(JSON.parse(compact))
  assert.deepEqual(keys, [...keys].sort())
})

test('importCatalog round-trips an export', () => {
  const json = toJson(exportCatalog(state, { versions: [{ version: 1, recordsDigest: recordsDigest(state), snapshotId: 's', surveyedAt: LATER_TS }] }))
  const res = importCatalog(json)
  assert.equal(res.ok, true, JSON.stringify(res.errors))
  assert.equal(recordsDigest(res.state), recordsDigest(state))
  assert.equal(res.document.versions.length, 1)
  assert.equal(importCatalog(JSON.parse(json)).ok, true)
})

test('importCatalog detects tampering', () => {
  const doc = JSON.parse(toJson(exportCatalog(state)))
  doc.records.repos[0].notes = 'tampered'
  assert.equal(importCatalog(doc).reason, 'digest_mismatch')
  const resigned = JSON.parse(toJson(exportCatalog(state)))
  resigned.records.repos[0].notes = 'tampered'
  const { documentDigest: _d, ...rest } = resigned
  resigned.documentDigest = sha256Hex(canonicalize(rest))
  assert.equal(importCatalog(resigned).reason, 'digest_mismatch', 'recordsDigest still catches it')
})

test('importCatalog refuses re-signed documents that break policy', () => {
  const doc = JSON.parse(toJson(exportCatalog(state)))
  const kratt = doc.records.repos.find((r) => r.name === 'KRATT-PRIME')
  kratt.targetPolicy = 'allowed'
  kratt.policyLocked = false
  const { documentDigest: _d, ...rest } = doc
  doc.documentDigest = sha256Hex(canonicalize(rest))
  const res = importCatalog(doc)
  assert.equal(res.ok, false)
  assert.equal(res.reason, 'policy_locked')
})

test('importCatalog rejects bad input without throwing', () => {
  assert.equal(importCatalog('not json').reason, 'malformed_input')
  assert.equal(importCatalog(42).reason, 'malformed_input')
  assert.equal(importCatalog('x'.repeat(2 * 1024 * 1024 + 1)).reason, 'malformed_input')
  assert.equal(importCatalog({ format: 'other' }).reason, 'unsupported_format')
  const live = JSON.parse(toJson(exportCatalog(state)))
  live.operational = true
  assert.equal(importCatalog(live).reason, 'operational_denied')
  const secret = JSON.parse(toJson(exportCatalog(state)))
  secret.records.repos[0].notes = 'ghp_abcdefghijklmnop1234'
  assert.equal(importCatalog(secret).reason, 'malformed_input')
  const noRecords = JSON.parse(toJson(exportCatalog(state)))
  delete noRecords.records
  const { documentDigest: _x, ...rest } = noRecords
  noRecords.documentDigest = sha256Hex(canonicalize(rest))
  assert.equal(importCatalog(noRecords).reason, 'malformed_input')
})

test('toMarkdownTable renders each kind', () => {
  const repos = toMarkdownTable(state, 'repo').split('\n')
  assert.equal(repos[0], '| fullName | default | work target | wave | policy |')
  assert.equal(repos.length, 2 + 13)
  assert.ok(repos.some((l) => l.includes('| antonioportfelli-boop/FRAME.9 | main | Forge.-9 @ 1ca4dcb | in_wave | allowed |')))
  assert.ok(toMarkdownTable(state, 'site').includes('| architect-3xtrinity | 31e7cbc9-76e4-41c0-bc7b-0c089947e2a5 | 6acaf6dbb69e967e39629c62 (ready) | yes | unknown |'))
  assert.ok(toMarkdownTable(state, 'model').includes('| o4-mini | reasoning | chat, reasoning, tools | mock |'))
  assert.ok(toMarkdownTable(state, 'binding').includes('| frame9-no-deploy | repo_site | antonioportfelli-boop/FRAME.9 | — | none |'))
  assert.equal(toMarkdownTable(state, 'volume'), '')
})
