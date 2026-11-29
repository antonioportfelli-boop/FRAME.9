import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeReceipt } from '../src/events.mjs'
import { BUILTIN_ROUTES, createRouter } from '../src/router.mjs'
import { createBuiltinWorkflows } from '../src/workflows.mjs'
import { SITES, createReceiptFactory } from '../fixtures/receipts.mjs'

const f = createReceiptFactory({ seed: 'router' })
const ev = (r) => normalizeReceipt(r).event

test('each receipt type routes to its workflow', () => {
  const r = createRouter()
  const cases = [
    [f.pullRequest({ action: 'opened' }), 'pr_opened_summary'],
    [f.pullRequest({ action: 'synchronize' }), 'pr_opened_summary'],
    [f.pullRequest({ action: 'ready_for_review' }), 'pr_opened_summary'],
    [f.pullRequest({ action: 'closed' }), 'pr_closed_record'],
    [f.push(), 'push_catalog_sync'],
    [f.workflowRun(), 'workflow_run_triage'],
    [f.deployPreview({ site: SITES.apex }), 'deploy_preview_meta'],
    [f.productionDeploy(), 'production_deploy_denied'],
    [f.completion(), 'completion_audit'],
    [f.deny(), 'deny_notice'],
    [f.heartbeat(), 'heartbeat'],
  ]
  for (const [receipt, wf] of cases) assert.equal(r.resolve(ev(receipt)).workflow, wf, receipt.type)
})

test('netlify.deploy with deploy-preview context is metadata, not a deploy', () => {
  const r = createRouter()
  const receipt = f.productionDeploy()
  const e = { ...ev(receipt), attrs: { ...ev(receipt).attrs, context: 'deploy-preview' } }
  assert.equal(r.resolve(e).workflow, 'deploy_preview_meta')
})

test('unmatched PR actions are unrouted', () => {
  const r = createRouter()
  assert.deepEqual(r.resolve(ev(f.pullRequest({ action: 'labeled' }))), { workflow: null, reason: 'unrouted' })
  assert.equal(r.resolve(null).reason, 'malformed_input')
})

test('custom routes take precedence and throwing predicates never match', () => {
  const r = createRouter({
    routes: [
      { type: 'github.push', when: () => { throw new Error('x') }, workflow: 'never' },
      { type: 'github.push', when: (e) => e.attrs.forced, workflow: 'forced_push_flow' },
    ],
  })
  assert.equal(r.resolve(ev(f.push({ forced: true }))).workflow, 'forced_push_flow')
  assert.equal(r.resolve(ev(f.push({ forced: false }))).workflow, 'push_catalog_sync')
  assert.deepEqual(r.counts(), { forced_push_flow: 1, push_catalog_sync: 1 })
})

test('includeBuiltins=false leaves only custom routes', () => {
  const r = createRouter({ includeBuiltins: false, routes: [{ type: 'nx.heartbeat', workflow: 'hb' }, { bad: true }] })
  assert.equal(r.routes().length, 1)
  assert.equal(r.resolve(ev(f.push())).reason, 'unrouted')
})

test('every built-in route targets a built-in workflow', () => {
  const names = new Set(createBuiltinWorkflows().map((w) => w.name))
  for (const route of BUILTIN_ROUTES) assert.ok(names.has(route.workflow), route.workflow)
})
