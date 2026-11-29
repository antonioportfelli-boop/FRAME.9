/** Aggregates every golden suite so tests can iterate them uniformly. */
import audit from './audit.mjs'
import catalog, { catalogAnchors } from './catalog.mjs'
import envelope from './envelope.mjs'
import { githubAnchors, githubRequest, githubResponse } from './github.mjs'
import { reasonCode, tokenState } from './misc.mjs'
import { netlifyAnchors, netlifyDeploy, netlifyProject } from './netlify.mjs'
import { openaiAnchors, openaiRequest, openaiResponse } from './openai.mjs'
import orchestrator, { orchestratorAnchors } from './orchestrator.mjs'
import receipt from './receipt.mjs'
import webhookHeaders from './webhook-headers.mjs'

export const SUITES = Object.freeze([
  envelope,
  receipt,
  webhookHeaders,
  githubRequest,
  githubResponse,
  netlifyProject,
  netlifyDeploy,
  openaiRequest,
  openaiResponse,
  audit,
  catalog,
  orchestrator,
  reasonCode,
  tokenState,
])

export const ANCHOR_CASES = Object.freeze([...githubAnchors, ...netlifyAnchors, ...openaiAnchors, ...catalogAnchors, ...orchestratorAnchors])
