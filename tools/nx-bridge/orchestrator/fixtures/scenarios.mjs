/**
 * Named end-to-end fixture workflows with their expected outcomes.
 * Each scenario: { name, receipts(factory) -> receipt[], overrides?, expect: [{ workflow, status, reason }] in processing order (strict mode) }.
 */
import { APEX, FRAME9, SITES, STEEL } from './receipts.mjs'

export const SCENARIOS = Object.freeze([
  {
    name: 'pr_opened_happy_path',
    receipts: (f) => [f.pullRequest({ number: 50 })],
    expect: [{ workflow: 'pr_opened_summary', status: 'completed', reason: 'ok' }],
  },
  {
    name: 'pr_opened_against_main_is_observed_not_failed',
    receipts: (f) => [f.pullRequest({ number: 50, base: 'main' })],
    expect: [{ workflow: 'pr_opened_summary', status: 'completed', reason: 'ok' }],
  },
  {
    name: 'pr_merge_request_denied_even_with_approval',
    receipts: (f) => [f.pullRequest({ number: 50, requested: ['merge'], humanApproved: true })],
    expect: [{ workflow: 'pr_opened_summary', status: 'denied', reason: 'denied_side_effect' }],
  },
  {
    name: 'pr_closed_merged_upstream_recorded',
    receipts: (f) => [f.pullRequest({ number: 50, action: 'closed', merged: true })],
    expect: [{ workflow: 'pr_closed_record', status: 'completed', reason: 'ok' }],
  },
  {
    name: 'pr_unknown_repo_fails_catalog',
    receipts: (f) => [f.pullRequest({ repo: 'someone/else', number: 1 })],
    expect: [{ workflow: 'pr_opened_summary', status: 'failed', reason: 'catalog_miss' }],
  },
  {
    name: 'push_work_branch',
    receipts: (f) => [f.push({ branch: 'Forge.-9' })],
    expect: [{ workflow: 'push_catalog_sync', status: 'completed', reason: 'ok' }],
  },
  {
    name: 'push_main_requested_denied',
    receipts: (f) => [f.push({ branch: 'main', requested: ['push_main'] })],
    expect: [{ workflow: 'push_catalog_sync', status: 'denied', reason: 'denied_side_effect' }],
  },
  {
    name: 'ci_red_run_triaged_with_mock_summary',
    receipts: (f) => [f.workflowRun({ conclusion: 'failure' })],
    expect: [{ workflow: 'workflow_run_triage', status: 'completed', reason: 'ok' }],
  },
  {
    name: 'ci_rerun_request_denied',
    receipts: (f) => [f.workflowRun({ requested: ['github_write'] })],
    expect: [{ workflow: 'workflow_run_triage', status: 'denied', reason: 'denied_side_effect' }],
  },
  {
    name: 'deploy_preview_metadata',
    receipts: (f) => [f.deployPreview({ site: SITES.apex })],
    expect: [{ workflow: 'deploy_preview_meta', status: 'completed', reason: 'ok' }],
  },
  {
    name: 'production_deploy_always_denied',
    receipts: (f) => [f.productionDeploy({ site: SITES.apex, humanApproved: true })],
    expect: [{ workflow: 'production_deploy_denied', status: 'denied', reason: 'denied_side_effect' }],
  },
  {
    name: 'mock_completion_audited',
    receipts: (f) => [f.completion({ source: 'mock' })],
    expect: [{ workflow: 'completion_audit', status: 'completed', reason: 'ok' }],
  },
  {
    name: 'live_completion_denied',
    receipts: (f) => [f.completion({ source: 'live' })],
    expect: [{ workflow: 'completion_audit', status: 'denied', reason: 'denied_side_effect' }],
  },
  {
    name: 'unknown_model_rejected',
    receipts: (f) => [f.completion({ model: 'gpt-9-imaginary' })],
    expect: [{ workflow: 'completion_audit', status: 'failed', reason: 'catalog_miss' }],
  },
  {
    name: 'deny_notice_and_heartbeat',
    receipts: (f) => [f.deny({ requested: ['deploy', 'enable_integration'] }), f.heartbeat({ offsetMs: 1 })],
    expect: [
      { workflow: 'deny_notice', status: 'completed', reason: 'ok' },
      { workflow: 'heartbeat', status: 'completed', reason: 'ok' },
    ],
  },
  {
    name: 'github_403_on_pull_fails_without_retry',
    overrides: { github: { [`GET /repos/${FRAME9}/pulls/50`]: { status: 403, body: { message: 'Forbidden' } } } },
    receipts: (f) => [f.pullRequest({ number: 50 })],
    expect: [{ workflow: 'pr_opened_summary', status: 'failed', reason: 'http_403' }],
  },
  {
    name: 'github_503_then_ok_retries',
    overrides: { github: { [`GET /repos/${FRAME9}/pulls/50`]: [{ status: 503, body: {} }, { status: 200, body: { number: 50, title: 't', state: 'open', base: { ref: 'Forge.-9' }, head: { sha: 'x' } } }] } },
    receipts: (f) => [f.pullRequest({ number: 50 })],
    expect: [{ workflow: 'pr_opened_summary', status: 'completed', reason: 'ok' }],
  },
  {
    name: 'multi_repo_mix',
    receipts: (f) => [
      f.pullRequest({ repo: APEX, number: 7, base: 'main', offsetMs: 0 }),
      f.pullRequest({ repo: STEEL, number: 89, base: 'main', offsetMs: 1 }),
      f.deployPreview({ site: SITES.krattFabric, offsetMs: 2 }),
      f.completion({ offsetMs: 3 }),
    ],
    expect: [
      { workflow: 'pr_opened_summary', status: 'completed', reason: 'ok' },
      { workflow: 'pr_opened_summary', status: 'completed', reason: 'ok' },
      { workflow: 'deploy_preview_meta', status: 'completed', reason: 'ok' },
      { workflow: 'completion_audit', status: 'completed', reason: 'ok' },
    ],
  },
])
