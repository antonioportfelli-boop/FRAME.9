import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createOrchestrator } from '../src/orchestrator.mjs'
import { validateWorkflow } from '../src/saga.mjs'
import { classifyConclusion, createBuiltinWorkflows } from '../src/workflows.mjs'
import { FRAME9, SITES, createReceiptFactory } from '../fixtures/receipts.mjs'
import { fixtureTransports } from '../fixtures/routes.mjs'
import { SCENARIOS } from '../fixtures/scenarios.mjs'

async function runScenario(s, extra = {}) {
  const f = createReceiptFactory({ seed: s.name })
  const transports = fixtureTransports(s.overrides)
  const o = createOrchestrator({ seed: s.name, transports, schedulerMode: 'strict', ...extra })
  for (const r of s.receipts(f)) assert.equal(o.ingestReceipt(r).status, 'ok')
  await o.run()
  return { o, transports }
}

test('all built-in workflows are structurally valid and uniquely named', () => {
  const defs = createBuiltinWorkflows()
  assert.equal(defs.length, 9)
  assert.equal(new Set(defs.map((d) => d.name)).size, 9)
  for (const d of defs) assert.deepEqual(validateWorkflow(d), { ok: true, errors: [] }, d.name)
})

for (const s of SCENARIOS) {
  test(`fixture scenario: ${s.name}`, async () => {
    const { o } = await runScenario(s)
    assert.deepEqual(
      o.outcomes().map((x) => ({ workflow: x.workflow, status: x.status, reason: x.reason })),
      s.expect,
    )
    assert.equal(o.verifyAudit().ok, true)
    assert.equal(o.snapshot().trace.open, 0)
  })
}

test('pr_opened_summary reads the PR, its files and produces a mock-only summary', async () => {
  const { o, transports } = await runScenario(SCENARIOS.find((s) => s.name === 'pr_opened_happy_path'))
  const [out] = o.outcomes()
  assert.deepEqual(out.steps.map((s) => s.name), ['side_effect_gate', 'catalog_lookup', 'check_pr_base', 'fetch_pull', 'fetch_files', 'mock_summary'])
  assert.equal(out.steps[0].status, 'skipped')
  assert.deepEqual(out.results.check_pr_base, { base: 'Forge.-9', allowed: true, expected: 'Forge.-9' })
  assert.equal(out.results.fetch_pull.number, 50)
  assert.equal(out.results.fetch_files.count, 3)
  assert.equal(out.results.mock_summary.source, 'mock')
  assert.match(out.results.mock_summary.text, /^mock:gpt-4o-mini:[0-9a-f]{24}$/)
  assert.deepEqual(transports.github.calls().map((c) => c.key), [`GET /repos/${FRAME9}/pulls/50`, `GET /repos/${FRAME9}/pulls/50/files`])
  const kinds = o.auditEntries().map((e) => e.kind)
  assert.deepEqual(kinds, ['client_call', 'client_call', 'mock', 'webhook'])
})

test('a PR into main is recorded as not an allowed base for FRAME.9', async () => {
  const { o } = await runScenario(SCENARIOS.find((s) => s.name === 'pr_opened_against_main_is_observed_not_failed'))
  assert.equal(o.outcomes()[0].results.check_pr_base.allowed, false)
})

test('draft PRs skip the mock summary', async () => {
  const f = createReceiptFactory({ seed: 'draft' })
  const transports = fixtureTransports({ github: { [`GET /repos/${FRAME9}/pulls/50`]: { status: 200, body: { number: 50, draft: true, base: { ref: 'Forge.-9' } } } } })
  const o = createOrchestrator({ seed: 'draft', transports })
  o.ingestReceipt(f.pullRequest({ number: 50, draft: true }))
  await o.run()
  const step = o.outcomes()[0].steps.find((s) => s.name === 'mock_summary')
  assert.equal(step.status, 'skipped')
})

test('a failing optional files step does not fail the PR saga', async () => {
  const f = createReceiptFactory({ seed: 'files-404' })
  const transports = fixtureTransports({ github: { [`GET /repos/${FRAME9}/pulls/50/files`]: { status: 404, body: {} } } })
  const o = createOrchestrator({ seed: 'files-404', transports })
  o.ingestReceipt(f.pullRequest({ number: 50 }))
  await o.run()
  const out = o.outcomes()[0]
  assert.equal(out.status, 'completed')
  assert.equal(out.steps.find((s) => s.name === 'fetch_files').reason, 'http_404')
})

test('merge requests are denied before any GitHub call is made', async () => {
  const { o, transports } = await runScenario(SCENARIOS.find((s) => s.name === 'pr_merge_request_denied_even_with_approval'))
  assert.equal(transports.github.callCount(), 0)
  const deny = o.auditEntries().find((e) => e.kind === 'deny' && e.payloadRedacted.decisions)
  assert.equal(deny.payloadRedacted.humanApproved, true)
  assert.deepEqual(deny.payloadRedacted.decisions.map((d) => [d.effect, d.allowed, d.detail]), [['merge', false, 'human_approval_insufficient']])
  assert.equal(o.auditEntries().at(-1).kind, 'deny')
})

test('pr_closed_record never claims the orchestrator merged', async () => {
  const { o } = await runScenario(SCENARIOS.find((s) => s.name === 'pr_closed_merged_upstream_recorded'))
  assert.deepEqual(o.outcomes()[0].results.record_close, { prNumber: 50, mergedUpstream: true, mergedByOrchestrator: false, baseRef: 'Forge.-9' })
})

test('push to the work branch matches the branch head', async () => {
  const { o } = await runScenario(SCENARIOS.find((s) => s.name === 'push_work_branch'))
  const r = o.outcomes()[0].results
  assert.deepEqual(r.classify_ref, { branch: 'Forge.-9', kind: 'work_branch', flags: [] })
  assert.equal(r.fetch_branch.matchesPush, true)
})

test('an observed push to main is flagged but nothing is pushed', async () => {
  const f = createReceiptFactory({ seed: 'main-push' })
  const transports = fixtureTransports()
  const o = createOrchestrator({ seed: 'main-push', transports })
  o.ingestReceipt(f.push({ branch: 'main', forced: true, after: '058293438757c6df5eb6d4d20c6562f1d318caca' }))
  await o.run()
  const r = o.outcomes()[0].results
  assert.deepEqual(r.classify_ref.flags, ['default_branch_push_observed', 'force_push_observed'])
  assert.equal(r.fetch_branch.protected, true)
  assert.ok(transports.github.calls().every((c) => c.request.method === 'GET'))
})

test('tag refs are classified without a branch read', async () => {
  const f = createReceiptFactory({ seed: 'tag' })
  const transports = fixtureTransports()
  const o = createOrchestrator({ seed: 'tag', transports })
  o.ingestReceipt({ ...f.push(), ref: 'refs/tags/v1' })
  await o.run()
  const out = o.outcomes()[0]
  assert.equal(out.status, 'completed')
  assert.equal(out.results.classify_ref.kind, 'non_branch_ref')
  assert.equal(transports.github.callCount(), 0)
})

test('red CI runs get a mock explanation; green runs do not', async () => {
  const red = await runScenario(SCENARIOS.find((s) => s.name === 'ci_red_run_triaged_with_mock_summary'))
  const r = red.o.outcomes()[0].results
  assert.equal(r.classify_run.verdict, 'red')
  assert.equal(r.classify_run.onWorkBranch, true)
  assert.equal(r.mock_summary.source, 'mock')

  const f = createReceiptFactory({ seed: 'green' })
  const transports = fixtureTransports({ github: { [`GET /repos/${FRAME9}/actions/runs/5`]: { status: 200, body: { id: 5, status: 'completed', conclusion: 'success', head_branch: 'Forge.-9' } } } })
  const o = createOrchestrator({ seed: 'green', transports })
  o.ingestReceipt(f.workflowRun({ runId: 5, conclusion: 'success' }))
  await o.run()
  const g = o.outcomes()[0]
  assert.equal(g.results.classify_run.verdict, 'green')
  assert.equal(g.steps.find((s) => s.name === 'mock_summary').status, 'skipped')
})

test('classifyConclusion covers GitHub conclusions', () => {
  assert.equal(classifyConclusion('in_progress', null), 'pending')
  assert.equal(classifyConclusion('completed', 'success'), 'green')
  assert.equal(classifyConclusion('completed', 'failure'), 'red')
  assert.equal(classifyConclusion('completed', 'timed_out'), 'red')
  assert.equal(classifyConclusion('completed', 'cancelled'), 'cancelled')
  assert.equal(classifyConclusion('completed', 'skipped'), 'neutral')
  assert.equal(classifyConclusion('completed', 'weird'), 'unknown')
  assert.equal(classifyConclusion(undefined, 'success'), 'green')
})

test('deploy preview metadata links APEX and reads only via preview_meta', async () => {
  const { o, transports } = await runScenario(SCENARIOS.find((s) => s.name === 'deploy_preview_metadata'))
  const r = o.outcomes()[0].results
  assert.equal(r.fetch_deploy.state, 'ready')
  assert.equal(r.fetch_deploy.context, 'deploy-preview')
  assert.match(r.fetch_deploy.previewUrl, /^https:\/\/.+netlify\.app$/)
  assert.deepEqual(r.link_repo.repos, ['3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK'])
  assert.deepEqual(transports.netlify.calls().map((c) => c.request.operation), ['get-deploy-for-site'])
})

test('SSO-protected sites are flagged on the preview record', async () => {
  const f = createReceiptFactory({ seed: 'sso' })
  const o = createOrchestrator({ seed: 'sso', transports: fixtureTransports() })
  o.ingestReceipt(f.deployPreview({ site: SITES.architect }))
  await o.run()
  assert.equal(o.outcomes()[0].results.link_repo.ssoProtected, true)
})

test('unknown Netlify sites fail with catalog_miss and no client call', async () => {
  const f = createReceiptFactory({ seed: 'site-miss' })
  const transports = fixtureTransports()
  const o = createOrchestrator({ seed: 'site-miss', transports })
  o.ingestReceipt(f.deployPreview({ site: { siteId: '00000000-0000-0000-0000-000000000000', deployId: 'abc' } }))
  await o.run()
  assert.equal(o.outcomes()[0].reason, 'catalog_miss')
  assert.equal(transports.netlify.callCount(), 0)
})

test('production deploy is denied and the Netlify client is never called', async () => {
  const { o, transports } = await runScenario(SCENARIOS.find((s) => s.name === 'production_deploy_always_denied'))
  assert.equal(transports.netlify.callCount(), 0)
  const out = o.outcomes()[0]
  assert.equal(out.failedStep, 'side_effect_gate')
  assert.equal(o.deadLetters()[0].requeueable, false)
})

test('production deploy without a requested effect is still denied at request_deploy', async () => {
  const f = createReceiptFactory({ seed: 'prod-no-req' })
  const transports = fixtureTransports()
  const o = createOrchestrator({ seed: 'prod-no-req', transports })
  o.ingestReceipt(f.productionDeploy({ requested: [] }))
  await o.run()
  const out = o.outcomes()[0]
  assert.deepEqual([out.status, out.reason, out.failedStep], ['denied', 'denied_side_effect', 'request_deploy'])
  assert.equal(transports.netlify.callCount(), 0)
})

test('live completion receipts are denied at live_source_guard', async () => {
  const { o } = await runScenario(SCENARIOS.find((s) => s.name === 'live_completion_denied'))
  assert.equal(o.outcomes()[0].failedStep, 'live_source_guard')
})

test('deny_notice evaluates each requested effect', async () => {
  const { o } = await runScenario(SCENARIOS.find((s) => s.name === 'deny_notice_and_heartbeat'))
  const r = o.outcomes()[0].results.record_deny
  assert.equal(r.denied, 2)
  assert.deepEqual(r.decisions.map((d) => d.effect), ['deploy', 'enable_integration'])
})

test('heartbeat reports queue, DLQ and budget health', async () => {
  const { o } = await runScenario(SCENARIOS.find((s) => s.name === 'deny_notice_and_heartbeat'))
  const h = o.outcomes()[1].results.health_probe
  assert.deepEqual(Object.keys(h).sort(), ['auditLength', 'budget', 'dlq', 'processed', 'queue'])
  assert.equal(h.processed, 1)
})

test('the 403 scenario attempts the pull exactly once and dead-letters without requeue', async () => {
  const s = SCENARIOS.find((x) => x.name === 'github_403_on_pull_fails_without_retry')
  const { o, transports } = await runScenario(s)
  assert.equal(transports.github.callCount(`GET /repos/${FRAME9}/pulls/50`), 1)
  const [dl] = o.deadLetters()
  assert.deepEqual([dl.reason, dl.requeueable], ['http_403', false])
  const rq = o.requeueDeadLetter(dl.dlqSeq)
  assert.deepEqual([rq.status, rq.reason], ['fail_closed', 'http_403'])
})

test('the 503 scenario retries once and succeeds', async () => {
  const s = SCENARIOS.find((x) => x.name === 'github_503_then_ok_retries')
  const { o, transports } = await runScenario(s)
  assert.equal(transports.github.callCount(`GET /repos/${FRAME9}/pulls/50`), 2)
  assert.equal(o.outcomes()[0].steps.find((x) => x.name === 'fetch_pull').attempts, 2)
})
