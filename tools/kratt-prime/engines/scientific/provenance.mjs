/** Provenance DAG: source → transform → claim. Broken graphs are rejected. */

import { canonicalize, sha256Hex } from './api.mjs'
import { isPlainObject, isHostileKey } from './plain.mjs'

const KINDS = new Set(['source', 'transform', 'claim'])

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0 && value.trim().length > 0
}

function checkNode(node) {
  if (!isPlainObject(node)) return { ok: false, reason: 'provenance_node_not_object' }
  for (const key of Object.keys(node)) {
    if (isHostileKey(key)) return { ok: false, reason: 'provenance_hostile_key' }
  }
  if (!nonEmptyString(node.id)) return { ok: false, reason: 'provenance_node_missing_id' }
  if (!KINDS.has(node.kind)) return { ok: false, reason: 'provenance_node_kind_invalid' }
  if (node.parents !== undefined && !Array.isArray(node.parents)) {
    return { ok: false, reason: 'provenance_parents_not_array' }
  }
  const parents = node.parents === undefined ? [] : node.parents
  for (const parent of parents) {
    if (!nonEmptyString(parent)) return { ok: false, reason: 'provenance_parent_id_invalid' }
  }
  if (node.kind === 'source') {
    if (parents.length !== 0) return { ok: false, reason: 'provenance_source_has_parents' }
    if (!nonEmptyString(node.citationId)) return { ok: false, reason: 'provenance_source_missing_citation' }
  }
  if (node.kind === 'transform') {
    if (parents.length === 0) return { ok: false, reason: 'provenance_transform_missing_parents' }
    if (!nonEmptyString(node.methodId)) return { ok: false, reason: 'provenance_transform_missing_method' }
  }
  if (node.kind === 'claim') {
    if (parents.length === 0) return { ok: false, reason: 'provenance_claim_missing_parents' }
    if (!nonEmptyString(node.claimId)) return { ok: false, reason: 'provenance_claim_missing_claim_id' }
  }
  return { ok: true, node: { ...node, parents: [...parents] } }
}

function hasCycle(nodes) {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const visiting = new Set()
  const visited = new Set()
  const visit = (id) => {
    if (visited.has(id)) return false
    if (visiting.has(id)) return true
    visiting.add(id)
    const node = byId.get(id)
    for (const parent of node.parents) {
      if (visit(parent)) return true
    }
    visiting.delete(id)
    visited.add(id)
    return false
  }
  for (const node of nodes) {
    if (visit(node.id)) return true
  }
  return false
}

function ancestors(startId, byId) {
  const out = new Set()
  const stack = [...byId.get(startId).parents]
  while (stack.length) {
    const id = stack.pop()
    if (out.has(id)) continue
    out.add(id)
    const node = byId.get(id)
    if (node) stack.push(...node.parents)
  }
  return out
}

export function validateProvenance({ nodes, claims, citationById }) {
  if (!Array.isArray(nodes)) return { ok: false, reason: 'provenance_nodes_not_array' }
  if (nodes.length === 0) return { ok: false, reason: 'provenance_empty' }
  const checked = []
  const byId = new Map()
  for (const raw of nodes) {
    const result = checkNode(raw)
    if (!result.ok) return result
    if (byId.has(result.node.id)) return { ok: false, reason: 'provenance_duplicate_id' }
    byId.set(result.node.id, result.node)
    checked.push(result.node)
  }
  for (const node of checked) {
    for (const parent of node.parents) {
      if (!byId.has(parent)) return { ok: false, reason: 'provenance_dangling_parent' }
    }
    if (node.kind === 'source' && !citationById.has(node.citationId)) {
      return { ok: false, reason: 'provenance_source_unknown_citation' }
    }
    if (node.kind === 'transform') {
      for (const parent of node.parents) {
        const kind = byId.get(parent).kind
        if (kind !== 'source' && kind !== 'transform') {
          return { ok: false, reason: 'provenance_transform_parent_kind' }
        }
      }
    }
    if (node.kind === 'claim') {
      for (const parent of node.parents) {
        if (byId.get(parent).kind !== 'transform') {
          return { ok: false, reason: 'provenance_claim_not_from_transform' }
        }
      }
    }
  }
  if (hasCycle(checked)) return { ok: false, reason: 'provenance_cycle' }

  for (const claim of claims) {
    const node = byId.get(claim.provenanceId)
    if (!node) return { ok: false, reason: 'provenance_claim_node_missing' }
    if (node.kind !== 'claim') return { ok: false, reason: 'provenance_claim_node_wrong_kind' }
    if (node.claimId !== claim.id) return { ok: false, reason: 'provenance_claim_id_mismatch' }
    const up = ancestors(node.id, byId)
    let hasSource = false
    let hasTransform = false
    for (const id of up) {
      const kind = byId.get(id).kind
      if (kind === 'source') hasSource = true
      if (kind === 'transform') hasTransform = true
    }
    if (!hasSource || !hasTransform) return { ok: false, reason: 'provenance_path_incomplete' }
  }

  const edges = []
  for (const node of checked) {
    for (const parent of node.parents) {
      edges.push({ from: parent, to: node.id })
    }
  }
  edges.sort((a, b) => {
    const left = `${a.from}\0${a.to}`
    const right = `${b.from}\0${b.to}`
    return left < right ? -1 : left > right ? 1 : 0
  })
  const stableNodes = [...checked].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const digest = sha256Hex(canonicalize({ nodes: stableNodes, edges }))
  return { ok: true, nodes: stableNodes, edges, digest }
}
