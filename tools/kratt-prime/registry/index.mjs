/** Public disabled-agent registry and capability-proposal API. Nothing here enables an agent. */
export {
  listAgents,
  listAgentsFrom,
  getAgent,
  loadAgentsDocument,
  assertAllDisabled,
  REGISTRY_API_VERSION,
  EXPECTED_AGENT_COUNT,
} from './agents.mjs'
export { createRegistry, loadProposalCatalog, PROPOSAL_STATUSES } from './proposals.mjs'
