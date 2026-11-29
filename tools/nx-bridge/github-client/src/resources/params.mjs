/**
 * Shared parameter vocabularies for resource endpoint tables.
 */

import { vCommitish, vEnum, vOwner, vPositiveInt, vRepo, vString } from '../validate.mjs'

export const REPO_PATH = Object.freeze({ owner: vOwner, repo: vRepo })

export const vDirection = vEnum(['asc', 'desc'])
export const vState = vEnum(['open', 'closed', 'all'])

/** GitHub logins used in filters such as `author`, `actor`, `creator`. */
export const vLogin = (value, name) => vOwner(value, name)

/** Workflow identifier: numeric id or a workflow file name. */
export function vWorkflowId(value, name = 'workflow_id') {
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) return vPositiveInt(value, name)
  return vString(value, name, { max: 255, pattern: /^[A-Za-z0-9._-]+\.ya?ml$/ })
}

/** Numeric ids (run, job, artifact, release, pull/issue numbers). */
export const vId = (value, name) => vPositiveInt(value, name)

export const vCommitRef = (value, name) => vCommitish(value, name)

/** Free-text search filters (author emails, artifact names). */
export const vText = (value, name) => vString(value, name, { max: 256 })
