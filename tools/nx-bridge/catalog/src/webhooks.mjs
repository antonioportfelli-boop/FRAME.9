/**
 * Webhook ingestion for the catalog.
 *
 * Verifies an nx receipt with the copied kernel (`verifyWebhook`: HMAC-SHA256,
 * 5-minute window, nonce replay) and turns catalog-relevant events into a
 * *proposal* snapshot (merge mode). Nothing is applied here.
 *
 *  github.push       default branch  -> proposes defaultHeadSha update
 *                    work-target     -> reports drift; never moves the pin
 *  netlify.deploy    known site      -> proposes currentDeploy update
 *  netlify.deploy_preview            -> informational preview event only
 *  anything else / do-not-target     -> ignored with a reason
 */
import { redactValue } from '../_common/integration-api.mjs'
import { verifyWebhook } from '../_common/webhook-receipt.mjs'
import { SNAPSHOT_FORMAT } from './snapshot.mjs'
import { findRepo, findSite } from './catalog-state.mjs'
import { isDoNotTarget } from './policy.mjs'
import { deepFreeze, digestOf, isPlainObject } from './util.mjs'
import { isCommitSha, isDeployState, isIsoTimestamp, isNetlifyObjectId, isPublicHttpUrl } from './validate.mjs'

export const CATALOG_EVENT_TYPES = Object.freeze(['github.push', 'netlify.deploy', 'netlify.deploy_preview'])

function result(ok, reason, extra = {}) {
  return deepFreeze({ ok, reason, event: extra.event ?? null, proposal: extra.proposal ?? null, receiptId: extra.receiptId ?? null })
}

function branchFromRef(ref) {
  if (typeof ref !== 'string' || !ref.startsWith('refs/heads/')) return null
  const branch = ref.slice('refs/heads/'.length)
  return branch || null
}

function proposalFor(receipt, surveyedAt, parts) {
  return {
    format: SNAPSHOT_FORMAT,
    snapshotId: `webhook-${digestOf({ id: receipt.id, nonce: receipt.nonce }).slice(0, 16)}`,
    surveyedAt,
    source: `webhook:${receipt.type}`,
    mode: 'merge',
    ...parts,
  }
}

/**
 * Maps an already-verified receipt to a catalog event and optional proposal.
 * Exposed separately so callers that verified elsewhere can reuse it.
 */
export function interpretReceipt(state, receipt) {
  if (!isPlainObject(receipt) || typeof receipt.type !== 'string') return result(false, 'malformed_input')
  if (!CATALOG_EVENT_TYPES.includes(receipt.type)) {
    return result(true, 'ignored', { event: { type: receipt.type, ignored: true }, receiptId: receipt.id })
  }
  const surveyedAt = isIsoTimestamp(receipt.ts) ? receipt.ts : null
  if (!surveyedAt) return result(false, 'malformed_input')
  const payload = isPlainObject(receipt.payloadRedacted) ? receipt.payloadRedacted : {}

  if (receipt.type === 'github.push') {
    if (typeof receipt.repo !== 'string') return result(false, 'malformed_input')
    if (isDoNotTarget(receipt.repo, state)) {
      return result(true, 'do_not_target', { event: { type: receipt.type, repo: receipt.repo, ignored: true }, receiptId: receipt.id })
    }
    const repo = findRepo(state, receipt.repo)
    if (!repo) return result(true, 'unknown_repo', { event: { type: receipt.type, repo: receipt.repo, ignored: true }, receiptId: receipt.id })
    const branch = branchFromRef(receipt.ref)
    const after = payload.after ?? payload.headSha
    if (!branch || !isCommitSha(after)) return result(false, 'malformed_input')
    const event = { type: receipt.type, repo: repo.fullName, branch, sha: after, drift: null }
    let proposal = null
    if (repo.workTarget && branch === repo.workTarget.branch && after !== repo.workTarget.sha) {
      event.drift = { pinned: repo.workTarget.sha, observed: after }
    }
    if (branch === repo.defaultBranch && after !== repo.defaultHeadSha) {
      const { kind: _k, id: _i, fullName: _f, ...rest } = repo
      proposal = proposalFor(receipt, surveyedAt, {
        repos: [{ ...rest, workTarget: repo.workTarget ? { ...repo.workTarget } : null, tags: [...repo.tags], defaultHeadSha: after, surveyedAt }],
      })
    }
    return result(true, proposal ? 'ok' : event.drift ? 'drift' : 'no_change', { event, proposal, receiptId: receipt.id })
  }

  const site = findSite(state, receipt.siteId ?? '')
  if (!site) {
    return result(true, 'not_found', { event: { type: receipt.type, siteId: receipt.siteId ?? null, ignored: true }, receiptId: receipt.id })
  }
  if (!isNetlifyObjectId(receipt.deployId)) return result(false, 'malformed_input')

  if (receipt.type === 'netlify.deploy_preview') {
    const previewUrl = isPublicHttpUrl(receipt.previewUrl) ? receipt.previewUrl : null
    return result(true, 'ok', {
      event: { type: receipt.type, siteId: site.siteId, siteName: site.name, deployId: receipt.deployId, previewUrl, ssoRequired: site.ssoRequired },
      receiptId: receipt.id,
    })
  }

  const deployState = payload.state
  if (!isDeployState(deployState)) return result(false, 'malformed_input')
  const event = { type: receipt.type, siteId: site.siteId, siteName: site.name, deployId: receipt.deployId, state: deployState }
  if (site.currentDeploy.id === receipt.deployId && site.currentDeploy.state === deployState) {
    return result(true, 'no_change', { event, receiptId: receipt.id })
  }
  // Only a ready production deploy becomes the site's current deploy.
  if (deployState !== 'ready') return result(true, 'no_change', { event, receiptId: receipt.id })
  const { kind: _k, id: _i, customDomain: _c, ...rest } = site
  const proposal = proposalFor(receipt, surveyedAt, {
    sites: [{ ...rest, currentDeploy: { id: receipt.deployId, state: deployState }, tags: [...site.tags], surveyedAt }],
  })
  return result(true, 'ok', { event, proposal, receiptId: receipt.id })
}

/**
 * Verifies and interprets a raw webhook body.
 * Options are passed to verifyWebhook: { secret, now, seenNonces, windowMs }.
 * Verification failures return the kernel reason (signature_invalid, replay,
 * timestamp_window, missing_token, malformed_input).
 */
export function ingestWebhook(state, rawBody, headers, options = {}) {
  let verified
  try {
    verified = verifyWebhook(rawBody, headers, options)
  } catch {
    return result(false, 'malformed_input')
  }
  if (verified.status !== 'ok') return result(false, verified.reason)
  // The kernel's rebuilt receipt (verified.output.receipt) re-derives
  // payloadRedacted from a `payload` field the wire body does not carry, so it
  // comes back empty. The signature was checked over the wire body's own
  // payloadRedacted, so interpret that body (re-redacted) instead.
  let parsed
  try {
    parsed = JSON.parse(rawBody)
  } catch {
    return result(false, 'malformed_input')
  }
  if (!isPlainObject(parsed)) return result(false, 'malformed_input')
  return interpretReceipt(state, { ...parsed, payloadRedacted: redactValue(isPlainObject(parsed.payloadRedacted) ? parsed.payloadRedacted : {}) })
}
