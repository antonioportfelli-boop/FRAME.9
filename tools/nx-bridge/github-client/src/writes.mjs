/**
 * Write surface. Every method here exists so that callers get a typed,
 * documented answer instead of `undefined is not a function` — and that
 * answer is always `fail_closed` / `denied_side_effect` this wave.
 *
 * Denials never call the transport, never read the token beyond the public
 * fingerprint, and ignore `humanApproved`, `force`, and any other override.
 */

/**
 * @typedef {object} WriteOperation
 * @property {string} name      dotted method name
 * @property {string} category  contract side-effect category (DENIED_SIDE_EFFECTS)
 * @property {string} http      the GitHub REST call it would have made
 */

/** @type {ReadonlyArray<Readonly<WriteOperation>>} */
export const WRITE_OPERATIONS = Object.freeze(
  [
    ['pulls.merge', 'merge', 'PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge'],
    ['pulls.create', 'github_write', 'POST /repos/{owner}/{repo}/pulls'],
    ['pulls.update', 'github_write', 'PATCH /repos/{owner}/{repo}/pulls/{pull_number}'],
    ['pulls.createReview', 'github_write', 'POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews'],
    ['pulls.submitReview', 'github_write', 'POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews/{review_id}/events'],
    ['pulls.updateBranch', 'github_write', 'PUT /repos/{owner}/{repo}/pulls/{pull_number}/update-branch'],
    ['repos.createOrUpdateFileContents', 'github_write', 'PUT /repos/{owner}/{repo}/contents/{path}'],
    ['repos.deleteFile', 'github_write', 'DELETE /repos/{owner}/{repo}/contents/{path}'],
    ['repos.createRelease', 'create_release', 'POST /repos/{owner}/{repo}/releases'],
    ['repos.updateRelease', 'create_release', 'PATCH /repos/{owner}/{repo}/releases/{release_id}'],
    ['repos.deleteRelease', 'github_write', 'DELETE /repos/{owner}/{repo}/releases/{release_id}'],
    ['repos.addCollaborator', 'github_write', 'PUT /repos/{owner}/{repo}/collaborators/{username}'],
    ['repos.removeCollaborator', 'github_write', 'DELETE /repos/{owner}/{repo}/collaborators/{username}'],
    ['repos.update', 'github_write', 'PATCH /repos/{owner}/{repo}'],
    ['repos.changeDefaultBranch', 'github_write', 'PATCH /repos/{owner}/{repo} {default_branch}'],
    ['repos.renameBranch', 'github_write', 'POST /repos/{owner}/{repo}/branches/{branch}/rename'],
    ['repos.merge', 'merge', 'POST /repos/{owner}/{repo}/merges'],
    ['repos.createDeployKey', 'github_write', 'POST /repos/{owner}/{repo}/keys'],
    ['repos.createDispatchEvent', 'github_write', 'POST /repos/{owner}/{repo}/dispatches'],
    ['repos.delete', 'github_write', 'DELETE /repos/{owner}/{repo}'],
    ['repos.createFork', 'github_write', 'POST /repos/{owner}/{repo}/forks'],
    ['git.createRef', 'github_write', 'POST /repos/{owner}/{repo}/git/refs'],
    ['git.updateRef', 'push_main', 'PATCH /repos/{owner}/{repo}/git/refs/{ref}'],
    ['git.forceUpdateRef', 'force_push', 'PATCH /repos/{owner}/{repo}/git/refs/{ref} {force:true}'],
    ['git.deleteRef', 'github_write', 'DELETE /repos/{owner}/{repo}/git/refs/{ref}'],
    ['git.createCommit', 'github_write', 'POST /repos/{owner}/{repo}/git/commits'],
    ['git.createTree', 'github_write', 'POST /repos/{owner}/{repo}/git/trees'],
    ['git.createTag', 'github_write', 'POST /repos/{owner}/{repo}/git/tags'],
    ['git.push', 'push_main', 'git push (via refs API)'],
    ['issues.create', 'github_write', 'POST /repos/{owner}/{repo}/issues'],
    ['issues.update', 'github_write', 'PATCH /repos/{owner}/{repo}/issues/{issue_number}'],
    ['issues.createComment', 'github_write', 'POST /repos/{owner}/{repo}/issues/{issue_number}/comments'],
    ['issues.addLabels', 'github_write', 'POST /repos/{owner}/{repo}/issues/{issue_number}/labels'],
    ['issues.lock', 'github_write', 'PUT /repos/{owner}/{repo}/issues/{issue_number}/lock'],
    ['actions.reRunWorkflow', 'github_write', 'POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun'],
    ['actions.reRunWorkflowFailedJobs', 'github_write', 'POST /repos/{owner}/{repo}/actions/runs/{run_id}/rerun-failed-jobs'],
    ['actions.reRunJobForWorkflowRun', 'github_write', 'POST /repos/{owner}/{repo}/actions/jobs/{job_id}/rerun'],
    ['actions.cancelWorkflowRun', 'github_write', 'POST /repos/{owner}/{repo}/actions/runs/{run_id}/cancel'],
    ['actions.createWorkflowDispatch', 'github_write', 'POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches'],
    ['actions.enableWorkflow', 'enable_integration', 'PUT /repos/{owner}/{repo}/actions/workflows/{workflow_id}/enable'],
    ['actions.disableWorkflow', 'github_write', 'PUT /repos/{owner}/{repo}/actions/workflows/{workflow_id}/disable'],
    ['actions.downloadArtifact', 'github_write', 'GET /repos/{owner}/{repo}/actions/artifacts/{artifact_id}/{archive_format} (writes an archive)'],
    ['actions.deleteArtifact', 'github_write', 'DELETE /repos/{owner}/{repo}/actions/artifacts/{artifact_id}'],
    ['actions.createOrUpdateRepoSecret', 'set_env', 'PUT /repos/{owner}/{repo}/actions/secrets/{secret_name}'],
    ['actions.createRepoVariable', 'set_env', 'POST /repos/{owner}/{repo}/actions/variables'],
  ].map(([name, category, http]) => Object.freeze({ name, category, http })),
)

/**
 * Top-level aliases kept for compatibility with the shared kernel
 * (`GITHUB_WRITE_METHODS` in `_common/github-client.mjs`).
 */
export const KERNEL_WRITE_ALIASES = Object.freeze({
  createFile: 'repos.createOrUpdateFileContents',
  mergePull: 'pulls.merge',
  createRelease: 'repos.createRelease',
  addCollaborator: 'repos.addCollaborator',
  changeDefaultBranch: 'repos.changeDefaultBranch',
  rerunWorkflow: 'actions.reRunWorkflow',
})

export function writeOperation(name) {
  return WRITE_OPERATIONS.find((op) => op.name === name) ?? null
}

/**
 * Builds denying methods bound to `pipeline.deny`.
 * @param {ReturnType<import('./pipeline.mjs').createPipeline>} pipeline
 * @returns {Record<string, (params?: object) => Promise<object>>}
 */
export function createWriteMethods(pipeline) {
  const methods = {}
  for (const op of WRITE_OPERATIONS) {
    methods[op.name] = async (params) => {
      const repo = describeRepo(params)
      return pipeline.deny({
        endpoint: op.name,
        resource: op.name.split('.')[0],
        method: op.http.split(' ')[0],
        path: null,
        query: {},
        repo,
        requestId: safeRequestId(params),
        humanApproved: Boolean(params && typeof params === 'object' && params.humanApproved === true),
        category: op.category,
      })
    }
  }
  return methods
}

function describeRepo(params) {
  if (!params || typeof params !== 'object') return null
  const { owner, repo } = params
  if (typeof owner !== 'string' || typeof repo !== 'string') return null
  if (!/^[A-Za-z0-9-]{1,39}$/.test(owner) || !/^[A-Za-z0-9._-]{1,100}$/.test(repo)) return null
  return `${owner}/${repo}`
}

function safeRequestId(params) {
  const id = params && typeof params === 'object' ? params.requestId : undefined
  return typeof id === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(id) ? id : undefined
}
