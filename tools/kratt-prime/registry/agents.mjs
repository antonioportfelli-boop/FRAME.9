/**
 * Read-only view of the 15 KRATT_PRIME agent slots.
 * agents.json is never written. Every slot stays disabled with role null.
 * Never throws.
 */
import { readFileSync } from 'node:fs'
import { inspectRequest, deepFreeze } from '../policy/inspect.mjs'
import { DISABLED_AGENT_IDS } from '../policy/actions.mjs'

export const REGISTRY_API_VERSION = 'kratt-registry/v1'
export const EXPECTED_AGENT_COUNT = 15

/**
 * @typedef {object} AgentSlot
 * @property {false} operational
 * @property {string} id
 * @property {false} enabled
 * @property {null} role
 * @property {string} state
 * @property {true} independent_validation_required
 * @property {false} self_approval
 */

function failList(reason) {
  return deepFreeze({
    operational: false,
    ok: false,
    reason,
    agents: [],
    count: 0,
    apiVersion: REGISTRY_API_VERSION,
  })
}

function okList(agents) {
  return deepFreeze({
    operational: false,
    ok: true,
    reason: null,
    agents,
    count: agents.length,
    apiVersion: REGISTRY_API_VERSION,
  })
}

function normalizeSlot(raw, index) {
  const expectedId = DISABLED_AGENT_IDS[index]
  if (!raw || typeof raw !== 'object') return null
  const id = typeof raw.id === 'string' ? raw.id : expectedId
  if (id !== expectedId) return null
  return deepFreeze({
    operational: false,
    id,
    enabled: false,
    role: null,
    state: typeof raw.state === 'string' ? raw.state : 'unimplemented',
    independent_validation_required: true,
    self_approval: false,
  })
}

/**
 * Parse a already-loaded agents document (or the default file).
 * @param {unknown} [document]
 * @returns {{ operational: false, ok: boolean, reason: string|null, agents: AgentSlot[], count: number, apiVersion: string }}
 */
export function listAgentsFrom(document) {
  try {
    const inspected = inspectRequest(document)
    if (!inspected.ok) return failList(inspected.reason)
    const agents = inspected.value.agents
    if (!Array.isArray(agents)) return failList('agents_missing')
    if (agents.length !== EXPECTED_AGENT_COUNT) return failList('agents_count')
    const slots = []
    for (let i = 0; i < agents.length; i++) {
      const slot = normalizeSlot(agents[i], i)
      if (!slot) return failList('agents_malformed')
      slots.push(slot)
    }
    const ids = new Set(slots.map((s) => s.id))
    if (ids.size !== EXPECTED_AGENT_COUNT) return failList('agents_duplicate')
    return okList(slots)
  } catch {
    return failList('hostile_input')
  }
}

/**
 * Read tools/kratt-prime/agents.json (read-only).
 * @param {{ readFileSync?: Function, url?: URL|string }} [options]
 */
export function loadAgentsDocument(options = {}) {
  try {
    const reader = typeof options.readFileSync === 'function' ? options.readFileSync : readFileSync
    const url = options.url ?? new URL('../agents.json', import.meta.url)
    const text = reader(url, 'utf8')
    const document = JSON.parse(String(text))
    return { ok: true, reason: null, document }
  } catch {
    return { ok: false, reason: 'agents_unreadable', document: null }
  }
}

/**
 * @param {{ readFileSync?: Function, url?: URL|string }} [options]
 */
export function listAgents(options = {}) {
  try {
    const loaded = loadAgentsDocument(options)
    if (!loaded.ok) return failList(loaded.reason)
    return listAgentsFrom(loaded.document)
  } catch {
    return failList('hostile_input')
  }
}

/**
 * @param {unknown} id
 * @param {{ readFileSync?: Function, url?: URL|string }} [options]
 */
export function getAgent(id, options = {}) {
  try {
    const listed = listAgents(options)
    if (!listed.ok) {
      return deepFreeze({ operational: false, ok: false, reason: listed.reason, agent: null })
    }
    if (typeof id !== 'string' || !id.trim()) {
      return deepFreeze({ operational: false, ok: false, reason: 'invalid_id', agent: null })
    }
    const agent = listed.agents.find((slot) => slot.id === id.trim().toLowerCase()) ?? null
    if (!agent) return deepFreeze({ operational: false, ok: false, reason: 'unknown_agent', agent: null })
    return deepFreeze({ operational: false, ok: true, reason: null, agent })
  } catch {
    return deepFreeze({ operational: false, ok: false, reason: 'hostile_input', agent: null })
  }
}

/**
 * Re-read agents.json and assert every slot is still disabled. Used after proposal workflows.
 * @param {{ readFileSync?: Function, url?: URL|string }} [options]
 */
export function assertAllDisabled(options = {}) {
  try {
    const listed = listAgents(options)
    if (!listed.ok) {
      return deepFreeze({ operational: false, ok: false, reason: listed.reason, enabledCount: -1 })
    }
    const enabledCount = listed.agents.filter((a) => a.enabled !== false || a.role !== null).length
    return deepFreeze({
      operational: false,
      ok: enabledCount === 0 && listed.count === EXPECTED_AGENT_COUNT,
      reason: enabledCount === 0 ? null : 'agent_enabled',
      enabledCount,
    })
  } catch {
    return deepFreeze({ operational: false, ok: false, reason: 'hostile_input', enabledCount: -1 })
  }
}
