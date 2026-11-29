/** The README is normative: it must document every reason code, capability, workflow and export. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as api from '../index.mjs'
import { ALLOWED_CAPABILITIES, DENIED_CAPABILITIES } from '../src/policy.mjs'
import { listReasons } from '../src/reasons.mjs'
import { createBuiltinWorkflows } from '../src/workflows.mjs'

const README = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'README.md'), 'utf8')

test('README lists every reason code', () => {
  for (const r of listReasons()) assert.ok(README.includes(`| \`${r.code}\` |`), r.code)
})

test('README policy table lists every capability with its verdict', () => {
  for (const cap of Object.keys(ALLOWED_CAPABILITIES)) assert.match(README, new RegExp(`\\| \`${cap.replace('.', '\\.')}\` \\| allow \\|`), cap)
  for (const cap of Object.keys(DENIED_CAPABILITIES)) assert.match(README, new RegExp(`\\| \`${cap.replace('.', '\\.')}\` \\| deny \\|`), cap)
})

test('README documents every built-in workflow', () => {
  for (const wf of createBuiltinWorkflows()) assert.ok(README.includes(`\`${wf.name}\``), wf.name)
})

test('README mentions every public orchestrator method', () => {
  const o = api.createOrchestrator()
  for (const [k, v] of Object.entries(o)) if (typeof v === 'function') assert.ok(README.includes(`\`${k}(`) || README.includes(`\`${k}\``), k)
})

test('index exports are all defined', () => {
  for (const [k, v] of Object.entries(api)) assert.notEqual(v, undefined, k)
  assert.ok(Object.keys(api).length >= 50)
})
