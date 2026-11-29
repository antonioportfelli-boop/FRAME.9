/**
 * `actions` (workflows, runs, jobs, artifact metadata) and `rateLimit`
 * namespaces. Artifact downloads and every mutation live in the denied write
 * surface; only metadata is readable here.
 */

import { defineEndpoint, opt } from '../endpoints.mjs'
import { vBoolean, vEnum, vRef, vSha } from '../validate.mjs'
import { REPO_PATH, vId, vLogin, vText, vWorkflowId } from './params.mjs'

const vEvent = vEnum(['push', 'pull_request', 'pull_request_target', 'workflow_dispatch', 'schedule', 'merge_group', 'release', 'workflow_run', 'dynamic'])
const vRunStatus = vEnum([
  'completed',
  'action_required',
  'cancelled',
  'failure',
  'neutral',
  'skipped',
  'stale',
  'success',
  'timed_out',
  'in_progress',
  'queued',
  'requested',
  'waiting',
  'pending',
])
const RUN_FILTERS = Object.freeze({
  actor: opt(vLogin),
  branch: opt(vRef),
  event: opt(vEvent),
  status: opt(vRunStatus),
  head_sha: opt(vSha),
  exclude_pull_requests: opt(vBoolean),
})

export const ACTIONS_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'actions.listRepoWorkflows',
    route: '/repos/{owner}/{repo}/actions/workflows',
    path: REPO_PATH,
    paginated: true,
    itemsKey: 'workflows',
    summary: 'Workflows defined in `.github/workflows` (`GET /repos/{owner}/{repo}/actions/workflows`); items under `workflows`.',
  }),
  defineEndpoint({
    name: 'actions.getWorkflow',
    route: '/repos/{owner}/{repo}/actions/workflows/{workflow_id}',
    path: { ...REPO_PATH, workflow_id: vWorkflowId },
    summary: 'One workflow by id or file name (`GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}`).',
  }),
  defineEndpoint({
    name: 'actions.listWorkflowRunsForRepo',
    route: '/repos/{owner}/{repo}/actions/runs',
    path: REPO_PATH,
    query: RUN_FILTERS,
    paginated: true,
    itemsKey: 'workflow_runs',
    refParam: 'branch',
    summary: 'Workflow runs of a repository, newest first (`GET /repos/{owner}/{repo}/actions/runs`); items under `workflow_runs`.',
  }),
  defineEndpoint({
    name: 'actions.listWorkflowRuns',
    route: '/repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs',
    path: { ...REPO_PATH, workflow_id: vWorkflowId },
    query: RUN_FILTERS,
    paginated: true,
    itemsKey: 'workflow_runs',
    refParam: 'branch',
    summary: 'Runs of one workflow (`GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs`).',
  }),
  defineEndpoint({
    name: 'actions.getWorkflowRun',
    route: '/repos/{owner}/{repo}/actions/runs/{run_id}',
    path: { ...REPO_PATH, run_id: vId },
    summary: 'One workflow run (`GET /repos/{owner}/{repo}/actions/runs/{run_id}`).',
  }),
  defineEndpoint({
    name: 'actions.listJobsForWorkflowRun',
    route: '/repos/{owner}/{repo}/actions/runs/{run_id}/jobs',
    path: { ...REPO_PATH, run_id: vId },
    query: { filter: opt(vEnum(['latest', 'all'])) },
    paginated: true,
    itemsKey: 'jobs',
    summary: 'Jobs of a workflow run with step conclusions (`GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs`); items under `jobs`.',
  }),
  defineEndpoint({
    name: 'actions.getJobForWorkflowRun',
    route: '/repos/{owner}/{repo}/actions/jobs/{job_id}',
    path: { ...REPO_PATH, job_id: vId },
    summary: 'One job (`GET /repos/{owner}/{repo}/actions/jobs/{job_id}`).',
  }),
  defineEndpoint({
    name: 'actions.listArtifactsForRepo',
    route: '/repos/{owner}/{repo}/actions/artifacts',
    path: REPO_PATH,
    query: { name: opt(vText) },
    paginated: true,
    itemsKey: 'artifacts',
    summary: 'Artifact metadata of a repository (`GET /repos/{owner}/{repo}/actions/artifacts`); items under `artifacts`.',
  }),
  defineEndpoint({
    name: 'actions.listWorkflowRunArtifacts',
    route: '/repos/{owner}/{repo}/actions/runs/{run_id}/artifacts',
    path: { ...REPO_PATH, run_id: vId },
    query: { name: opt(vText) },
    paginated: true,
    itemsKey: 'artifacts',
    summary: 'Artifact metadata of one run (`GET /repos/{owner}/{repo}/actions/runs/{run_id}/artifacts`).',
  }),
  defineEndpoint({
    name: 'actions.getArtifact',
    route: '/repos/{owner}/{repo}/actions/artifacts/{artifact_id}',
    path: { ...REPO_PATH, artifact_id: vId },
    summary: 'Metadata of one artifact; never downloads the archive (`GET /repos/{owner}/{repo}/actions/artifacts/{artifact_id}`).',
  }),
])

export const RATE_LIMIT_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'rateLimit.get',
    route: '/rate_limit',
    path: {},
    summary: 'Current rate-limit status per resource (`GET /rate_limit`). Does not count against the core limit.',
  }),
])
