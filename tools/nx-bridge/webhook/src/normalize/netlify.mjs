/**
 * Netlify deploy normaliser: netlify.deploy_preview / netlify.deploy.
 *
 * `context: "deploy-preview"` maps to netlify.deploy_preview; production and
 * branch deploys map to netlify.deploy. Admin URLs, build logs, environment
 * and user objects are dropped. Known sites from the BUILD-NX survey are
 * annotated (fixtures only, never contacted).
 */
import { bool, branchName, fail, firstLine, int, isObject, iso, oneOf, sha40, str, urlOn, UUID_RE } from './util.mjs'

export const NETLIFY_STATES = Object.freeze([
  'new',
  'pending_review',
  'accepted',
  'rejected',
  'enqueued',
  'building',
  'uploading',
  'uploaded',
  'preparing',
  'prepared',
  'processing',
  'processed',
  'ready',
  'error',
  'retrying',
])
export const PREVIEW_CONTEXTS = Object.freeze(['deploy-preview'])
export const DEPLOY_CONTEXTS = Object.freeze(['production', 'branch-deploy', 'branch', 'dev'])
const NETLIFY_HOSTS = ['netlify.app', 'netlify.com']
const DEPLOY_ID_RE = /^[0-9a-f]{24}$/

export const KNOWN_SITES = Object.freeze({
  '1082c1a5-9e71-43ca-a70d-cf4c1c30c942': Object.freeze({ name: 'kratt-fabric', sso: false }),
  '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5': Object.freeze({ name: 'architect-3xtrinity', sso: true }),
  'f07f0144-9ba2-40b2-a151-840932c4142f': Object.freeze({ name: 'apex-offer-desk', sso: false }),
})

export function normalizeNetlify(event, payload) {
  if (!isObject(payload)) return fail('schema_invalid', 'netlify payload not an object')
  const deployId = typeof payload.id === 'string' && DEPLOY_ID_RE.test(payload.id) ? payload.id : null
  if (!deployId) return fail('schema_invalid', 'netlify: id')
  const siteId = typeof payload.site_id === 'string' && UUID_RE.test(payload.site_id) ? payload.site_id : null
  if (!siteId) return fail('schema_invalid', 'netlify: site_id')
  const state = oneOf(payload.state, NETLIFY_STATES)
  if (!state) return fail('schema_invalid', 'netlify: state')
  const context = typeof payload.context === 'string' ? payload.context : null
  let type
  if (PREVIEW_CONTEXTS.includes(context)) type = 'netlify.deploy_preview'
  else if (DEPLOY_CONTEXTS.includes(context)) type = 'netlify.deploy'
  else return fail('schema_invalid', 'netlify: context')
  const previewUrl = urlOn(payload.deploy_ssl_url, NETLIFY_HOSTS) ?? urlOn(payload.deploy_url, NETLIFY_HOSTS)
  const known = Object.prototype.hasOwnProperty.call(KNOWN_SITES, siteId) ? KNOWN_SITES[siteId] : null
  const fields = {
    deployId,
    siteId,
    siteName: str(payload.name, 100),
    knownSite: known ? known.name : null,
    ssoProtected: known ? known.sso : null,
    event,
    state,
    context,
    branch: branchName(payload.branch),
    commitRef: sha40(payload.commit_ref),
    commitUrl: urlOn(payload.commit_url, ['github.com']),
    reviewId: int(payload.review_id, { min: 1 }),
    reviewUrl: urlOn(payload.review_url, ['github.com']),
    previewUrl,
    siteUrl: urlOn(payload.ssl_url, NETLIFY_HOSTS) ?? urlOn(payload.url, NETLIFY_HOSTS),
    title: firstLine(payload.title, 200),
    errorMessage: firstLine(payload.error_message, 300),
    framework: str(payload.framework, 64),
    deployTimeSeconds: int(payload.deploy_time, { min: 0 }),
    locked: bool(payload.locked) ?? false,
    skipped: bool(payload.skipped) ?? false,
    createdAt: iso(payload.created_at),
    updatedAt: iso(payload.updated_at),
    publishedAt: iso(payload.published_at),
  }
  return {
    ok: true,
    type,
    action: 'preview_meta',
    fields,
    refs: {
      repo: null,
      ref: fields.branch ? `refs/heads/${fields.branch}` : null,
      siteId,
      deployId,
      previewUrl,
    },
  }
}
