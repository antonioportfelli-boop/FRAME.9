/**
 * Scripted upstream responses for the GitHub and Netlify mock transports.
 * Bodies mirror the shape of the real REST responses for the fields the
 * workflows read; values come from the 2026-11-29 survey fixtures.
 */
import { createGithubTransport, createNetlifyTransport } from '../src/transports.mjs'
import { APEX, BASE_SHA, FRAME9, SITES, STEEL } from './receipts.mjs'

export function pullBody({ number = 50, title = 'feat: nx-bridge orchestrator', base = 'Forge.-9', head = 'feat/nx-bridge-orchestrator', draft = false, additions = 5600, deletions = 0, changedFiles = 30 } = {}) {
  return { number, title, state: 'open', draft, head: { ref: head, sha: BASE_SHA }, base: { ref: base }, additions, deletions, changed_files: changedFiles }
}

export function filesBody(n = 3) {
  return Array.from({ length: n }, (_, i) => ({ filename: `tools/nx-bridge/orchestrator/src/file${i}.mjs`, status: 'added' }))
}

export function githubRoutes({ repo = FRAME9, pr = 50, runId = 46223627787 } = {}) {
  const base = `/repos/${repo}`
  return {
    [`GET ${base}/pulls/${pr}`]: { status: 200, headers: { etag: '"p1"', 'x-ratelimit-remaining': '4999' }, body: pullBody({ number: pr }) },
    [`GET ${base}/pulls/${pr}/files`]: { status: 200, headers: {}, body: filesBody(3) },
    [`GET ${base}/branches/Forge.-9`]: { status: 200, headers: {}, body: { name: 'Forge.-9', protected: false, commit: { sha: BASE_SHA } } },
    [`GET ${base}/branches/main`]: { status: 200, headers: {}, body: { name: 'main', protected: true, commit: { sha: '058293438757c6df5eb6d4d20c6562f1d318caca' } } },
    [`GET ${base}/actions/runs/${runId}`]: { status: 200, headers: {}, body: { id: runId, name: 'CI', status: 'completed', conclusion: 'failure', head_branch: 'Forge.-9', html_url: `https://github.com/${repo}/actions/runs/${runId}` } },
  }
}

export function allGithubRoutes() {
  return {
    ...githubRoutes({ repo: FRAME9 }),
    ...githubRoutes({ repo: APEX, pr: 7, runId: 1001 }),
    ...githubRoutes({ repo: STEEL, pr: 89, runId: 2002 }),
  }
}

export function deployBody({ site = SITES.apex, deployId = site.deployId, state = 'ready', context = 'deploy-preview', branch = 'feat/x' } = {}) {
  return { id: deployId, site_id: site.siteId, state, context, branch, commit_ref: BASE_SHA, deploy_ssl_url: `https://${deployId}--preview.netlify.app`, published_at: null }
}

export function netlifyRoutes() {
  const out = {}
  for (const site of Object.values(SITES)) {
    out[`get-deploy-for-site ${site.siteId} ${site.deployId}`] = { status: 200, body: deployBody({ site }) }
    out[`get-project ${site.siteId}`] = { status: 200, body: { id: site.siteId, state: 'current' } }
  }
  return out
}

export function fixtureTransports(overrides = {}) {
  return {
    github: createGithubTransport({ ...allGithubRoutes(), ...(overrides.github ?? {}) }),
    netlify: createNetlifyTransport({ ...netlifyRoutes(), ...(overrides.netlify ?? {}) }),
  }
}
