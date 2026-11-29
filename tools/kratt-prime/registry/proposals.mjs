/**
 * Capability-proposal workflow. Proposals never enable an agent or assign a role.
 * A proposer cannot validate their own proposal. Never throws.
 */
import { readFileSync } from 'node:fs'
import { inspectRequest, inspectValue, deepFreeze } from '../policy/inspect.mjs'
import { containsSecrets, redact } from '../policy/secrets.mjs'
import { DISABLED_AGENT_IDS, normalizeAgentId } from '../policy/actions.mjs'
import { asId } from '../policy/result.mjs'
import { canonicalize, sha256Hex } from '../audit/canonicalize.mjs'
import { createMemorySink, wrapSink } from '../audit/sink.mjs'
import { listAgents, getAgent, assertAllDisabled, loadAgentsDocument, REGISTRY_API_VERSION } from './agents.mjs'

export const PROPOSAL_STATUSES = Object.freeze(['pending', 'advisory_accepted', 'rejected'])

function fail(reason, extra = {}) {
  return deepFreeze({
    operational: false,
    ok: false,
    allowed: false,
    reason,
    proposal: extra.proposal ?? null,
    enabled: false,
    role: null,
    apiVersion: REGISTRY_API_VERSION,
  })
}

function ok(reason, proposal) {
  return deepFreeze({
    operational: false,
    ok: true,
    allowed: proposal.status === 'advisory_accepted',
    reason,
    proposal,
    enabled: false,
    role: null,
    apiVersion: REGISTRY_API_VERSION,
  })
}

function asCapabilityList(raw) {
  const inspected = inspectValue(raw, { root: false })
  if (!inspected.ok) return { ok: false, reason: inspected.reason, capabilities: [] }
  const value = inspected.value
  if (!Array.isArray(value)) return { ok: false, reason: 'capabilities_not_array', capabilities: [] }
  const capabilities = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) {
      return { ok: false, reason: 'capabilities_malformed', capabilities: [] }
    }
    capabilities.push(item.trim())
  }
  return { ok: true, reason: null, capabilities: Object.freeze(capabilities) }
}

function freezeProposal(row) {
  return deepFreeze({
    operational: false,
    id: row.id,
    agentId: row.agentId,
    proposerId: row.proposerId,
    validatorId: row.validatorId ?? null,
    capabilities: Array.isArray(row.capabilities) ? [...row.capabilities] : [],
    status: row.status,
    enabled: false,
    role: null,
    inverse: row.inverse ?? null,
    createdAt: row.createdAt ?? 0,
    validatedAt: row.validatedAt ?? null,
  })
}

/**
 * Load the committed side-catalog schema (read-only).
 * @param {{ readFileSync?: Function, url?: URL|string }} [options]
 */
export function loadProposalCatalog(options = {}) {
  try {
    const reader = typeof options.readFileSync === 'function' ? options.readFileSync : readFileSync
    const url = options.url ?? new URL('./capability-proposals.json', import.meta.url)
    const document = JSON.parse(String(reader(url, 'utf8')))
    const inspected = inspectRequest(document)
    if (!inspected.ok) return deepFreeze({ operational: false, ok: false, reason: inspected.reason, catalog: null })
    if (document.operational !== false || document.enablesAgents !== false) {
      return deepFreeze({ operational: false, ok: false, reason: 'catalog_operational', catalog: null })
    }
    if (!Array.isArray(document.proposals)) {
      return deepFreeze({ operational: false, ok: false, reason: 'catalog_malformed', catalog: null })
    }
    return deepFreeze({
      operational: false,
      ok: true,
      reason: null,
      catalog: {
        state: document.state,
        operational: false,
        enablesAgents: false,
        proposals: document.proposals,
      },
    })
  } catch {
    return deepFreeze({ operational: false, ok: false, reason: 'catalog_unreadable', catalog: null })
  }
}

/**
 * @param {{ sink?: import('../audit/sink.mjs').SinkAdapter, now?: () => number, agents?: object }} [options]
 */
export function createRegistry(options = {}) {
  const sink = wrapSink(options.sink ?? createMemorySink())
  const now = typeof options.now === 'function' ? options.now : () => 0
  const agentOptions = options.agents ?? {}

  function loadRows() {
    try {
      const rows = sink.load()
      return Array.isArray(rows) ? rows : []
    } catch {
      return []
    }
  }

  function saveRows(rows) {
    sink.save(rows)
  }

  function listProposals() {
    try {
      return deepFreeze({
        operational: false,
        ok: true,
        reason: null,
        proposals: loadRows().map((row) => freezeProposal(row)),
        count: loadRows().length,
      })
    } catch {
      return deepFreeze({ operational: false, ok: false, reason: 'hostile_input', proposals: [], count: 0 })
    }
  }

  function getProposal(id) {
    try {
      const key = asId(id)
      if (!key) return fail('invalid_id')
      const row = loadRows().find((item) => item && item.id === key)
      if (!row) return fail('unknown_proposal')
      return ok('found', freezeProposal(row))
    } catch {
      return fail('hostile_input')
    }
  }

  /**
   * @param {unknown} request
   */
  function propose(request) {
    try {
      const inspected = inspectRequest(request)
      if (!inspected.ok) return fail(inspected.reason)
      const plain = inspected.value
      if (containsSecrets(plain)) return fail('token_field_rejected')

      const listed = listAgents(agentOptions)
      if (!listed.ok) return fail(listed.reason)

      const agentId = normalizeAgentId(plain.agentId ?? plain.agent)
      if (!agentId || !DISABLED_AGENT_IDS.includes(agentId)) return fail('disabled_agent_required')

      const proposerId = asId(plain.proposerId ?? plain.actorId)
      if (!proposerId) return fail('proposer_required')

      const caps = asCapabilityList(plain.capabilities)
      if (!caps.ok) return fail(caps.reason)

      let at
      try {
        at = Number(now())
        if (!Number.isFinite(at)) at = 0
      } catch {
        at = 0
      }

      const material = {
        agentId,
        proposerId,
        capabilities: caps.capabilities,
        createdAt: at,
        seq: loadRows().length,
      }
      const canon = canonicalize(material)
      if (!canon.ok) return fail(canon.reason)
      const id = `prop-${sha256Hex(canon.text).slice(0, 24)}`

      if (loadRows().some((row) => row && row.id === id)) return fail('duplicate_proposal')

      const row = freezeProposal({
        id,
        agentId,
        proposerId,
        validatorId: null,
        capabilities: caps.capabilities,
        status: 'pending',
        enabled: false,
        role: null,
        inverse: null,
        createdAt: at,
        validatedAt: null,
      })
      saveRows(loadRows().concat([row]))
      const stillDisabled = assertAllDisabled(agentOptions)
      if (!stillDisabled.ok) return fail('agent_enable_blocked')
      return ok('proposed', row)
    } catch {
      return fail('hostile_input')
    }
  }

  /**
   * Independent validation of a pending proposal. The proposer cannot validate it.
   * Acceptance is advisory only: the agent stays disabled and role stays null.
   * @param {unknown} request
   */
  function validateProposal(request) {
    try {
      const inspected = inspectRequest(request)
      if (!inspected.ok) return fail(inspected.reason)
      const plain = inspected.value
      if (containsSecrets(plain)) return fail('token_field_rejected')

      const proposalId = asId(plain.proposalId ?? plain.id)
      const validatorId = asId(plain.validatorId ?? plain.actorId)
      if (!proposalId) return fail('invalid_id')
      if (!validatorId) return fail('validator_required')

      const rows = loadRows()
      const index = rows.findIndex((row) => row && row.id === proposalId)
      if (index < 0) return fail('unknown_proposal')
      const current = rows[index]
      if (current.status !== 'pending') return fail('proposal_not_pending')
      if (current.proposerId === validatorId) return fail('self_approval_denied')

      const accept = plain.accept !== false && plain.reject !== true
      let at
      try {
        at = Number(now())
        if (!Number.isFinite(at)) at = 0
      } catch {
        at = 0
      }

      const updated = freezeProposal({
        ...current,
        validatorId,
        status: accept ? 'advisory_accepted' : 'rejected',
        enabled: false,
        role: null,
        validatedAt: at,
        inverse: accept
          ? {
              description: `Revoke advisory capability proposal ${proposalId} for agent ${current.agentId}`,
              action: 'revoke_advisory_proposal',
              agentId: current.agentId,
              proposalId,
            }
          : null,
      })
      const next = rows.slice()
      next[index] = updated
      saveRows(next)
      const stillDisabled = assertAllDisabled(agentOptions)
      if (!stillDisabled.ok) return fail('agent_enable_blocked')
      return ok(accept ? 'advisory_accepted' : 'rejected', updated)
    } catch {
      return fail('hostile_input')
    }
  }

  function snapshot() {
    try {
      const listed = listAgents(agentOptions)
      const proposals = listProposals()
      const catalog = loadProposalCatalog()
      const fileState = loadAgentsDocument(agentOptions)
      return deepFreeze({
        operational: false,
        ok: listed.ok && proposals.ok,
        reason: listed.ok ? proposals.reason : listed.reason,
        agents: listed.agents,
        agentCount: listed.count,
        allDisabled: listed.ok && listed.agents.every((a) => a.enabled === false && a.role === null),
        proposals: proposals.proposals,
        catalogOk: catalog.ok,
        agentsFileReadable: fileState.ok,
        enabled: false,
        apiVersion: REGISTRY_API_VERSION,
      })
    } catch {
      return deepFreeze({
        operational: false,
        ok: false,
        reason: 'hostile_input',
        agents: [],
        agentCount: 0,
        allDisabled: false,
        proposals: [],
        catalogOk: false,
        agentsFileReadable: false,
        enabled: false,
        apiVersion: REGISTRY_API_VERSION,
      })
    }
  }

  return {
    propose,
    validateProposal,
    listProposals,
    getProposal,
    listAgents: () => listAgents(agentOptions),
    getAgent: (id) => getAgent(id, agentOptions),
    snapshot,
    assertAllDisabled: () => assertAllDisabled(agentOptions),
  }
}
