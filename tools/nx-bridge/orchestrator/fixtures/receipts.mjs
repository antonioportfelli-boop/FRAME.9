/**
 * Deterministic receipt fixtures. Every id, nonce and timestamp is derived
 * from the factory seed and an offset from the logical epoch, so fixture
 * receipts are byte-identical across runs. No secrets: the only "secret" used
 * by the webhook helpers is the test HMAC key below, which is not a credential.
 */
import { buildReceipt } from '../_common/webhook-receipt.mjs'
import { DEFAULT_EPOCH_MS } from '../src/clock.mjs'
import { createIdFactory } from '../src/rng.mjs'

export const TEST_WEBHOOK_KEY = 'nx-l02-test-hmac-key-not-a-credential'
export const FRAME9 = 'antonioportfelli-boop/FRAME.9'
export const APEX = '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK'
export const STEEL = '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-'
export const SITES = Object.freeze({
  krattFabric: Object.freeze({ siteId: '1082c1a5-9e71-43ca-a70d-cf4c1c30c942', deployId: '6b09b607805084bf9ffa1a49' }),
  architect: Object.freeze({ siteId: '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5', deployId: '6acaf6dbb69e967e39629c62' }),
  apex: Object.freeze({ siteId: 'f07f0144-9ba2-40b2-a151-840932c4142f', deployId: '6ab86a657189d8ae2f4df66f' }),
})
export const BASE_SHA = '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed'

function sideEffectFields({ requested, humanApproved }) {
  const out = {}
  if (Array.isArray(requested) && requested.length) out.requestedSideEffects = requested
  else if (typeof requested === 'string') out.requestedSideEffect = requested
  if (humanApproved === true) out.humanApproved = true
  return out
}

export function createReceiptFactory({ seed = 'fixtures', epochMs = DEFAULT_EPOCH_MS, secret = TEST_WEBHOOK_KEY } = {}) {
  const ids = createIdFactory(seed)
  const iso = (offsetMs = 0) => new Date(epochMs + offsetMs).toISOString()

  function make(fields) {
    return buildReceipt({ id: ids('nxr'), nonce: ids('nxn'), secret, seed, requestId: ids('req'), ...fields })
  }

  return Object.freeze({
    iso,
    pullRequest({ repo = FRAME9, number = 50, action = 'opened', head = 'feat/nx-bridge-orchestrator', base = 'Forge.-9', title = 'feat: nx-bridge orchestrator', draft = false, merged = false, headSha = BASE_SHA, offsetMs = 0, requested, humanApproved } = {}) {
      return make({
        ts: iso(offsetMs),
        source: 'github',
        type: 'github.pull_request',
        repo,
        ref: `refs/heads/${head}`,
        payload: { action, number, pull_request: { number, title, draft, merged, head: { ref: head, sha: headSha }, base: { ref: base } }, ...sideEffectFields({ requested, humanApproved }) },
      })
    },
    push({ repo = FRAME9, branch = 'Forge.-9', after = BASE_SHA, before = '0'.repeat(40), commits = 1, forced = false, offsetMs = 0, requested, humanApproved } = {}) {
      return make({
        ts: iso(offsetMs),
        source: 'github',
        type: 'github.push',
        repo,
        ref: `refs/heads/${branch}`,
        payload: { after, before, forced, commits: Array.from({ length: commits }, (_, i) => ({ id: `c${i}` })), ...sideEffectFields({ requested, humanApproved }) },
      })
    },
    workflowRun({ repo = FRAME9, runId = 46223627787, name = 'CI', status = 'completed', conclusion = 'failure', branch = 'Forge.-9', offsetMs = 0, requested, humanApproved } = {}) {
      return make({
        ts: iso(offsetMs),
        source: 'github',
        type: 'github.workflow_run',
        repo,
        ref: `refs/heads/${branch}`,
        payload: { workflow_run: { id: runId, name, status, conclusion, head_branch: branch, head_sha: BASE_SHA }, ...sideEffectFields({ requested, humanApproved }) },
      })
    },
    deployPreview({ site = SITES.apex, deployId = site.deployId, state = 'ready', context = 'deploy-preview', branch = 'feat/x', commitRef = BASE_SHA, previewUrl, offsetMs = 0, requested, humanApproved } = {}) {
      return make({
        ts: iso(offsetMs),
        source: 'netlify',
        type: 'netlify.deploy_preview',
        siteId: site.siteId,
        deployId,
        previewUrl: previewUrl ?? `https://deploy-preview-1--${deployId}.netlify.app`,
        payload: { context, state, branch, commit_ref: commitRef, ...sideEffectFields({ requested, humanApproved }) },
      })
    },
    productionDeploy({ site = SITES.apex, deployId = site.deployId, state = 'building', offsetMs = 0, humanApproved, requested = 'deploy' } = {}) {
      return make({
        ts: iso(offsetMs),
        source: 'netlify',
        type: 'netlify.deploy',
        siteId: site.siteId,
        deployId,
        payload: { context: 'production', state, ...sideEffectFields({ requested, humanApproved }) },
      })
    },
    completion({ model = 'gpt-4o-mini', source = 'mock', promptDigest = 'a'.repeat(64), offsetMs = 0, requested, humanApproved } = {}) {
      return make({
        ts: iso(offsetMs),
        source: 'openai',
        type: 'openai.completion',
        payload: { model, source, promptDigest, ...sideEffectFields({ requested, humanApproved }) },
      })
    },
    deny({ requested = ['merge'], humanApproved, offsetMs = 0 } = {}) {
      return make({ ts: iso(offsetMs), source: 'nx', type: 'nx.deny', payload: { ...sideEffectFields({ requested, humanApproved }) } })
    },
    heartbeat({ offsetMs = 0, beat = 1 } = {}) {
      return make({ ts: iso(offsetMs), source: 'nx', type: 'nx.heartbeat', payload: { beat } })
    },
  })
}

/** Serialise a receipt as a webhook body + headers, as the receiving edge would see it. */
export function toWebhook(receipt) {
  return { rawBody: JSON.stringify(receipt), headers: { 'x-nx-signature': receipt.signature.hex, 'content-type': 'application/json' } }
}
