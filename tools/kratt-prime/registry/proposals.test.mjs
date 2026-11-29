import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRegistry, loadProposalCatalog } from './proposals.mjs'
import { listAgents } from './agents.mjs'
import { createMemorySink } from '../audit/sink.mjs'

test('capability proposals never enable an agent or assign a role', () => {
  const registry = createRegistry({ now: () => 10 })
  const proposed = registry.propose({
    agentId: 'kratt-03',
    proposerId: 'alice',
    capabilities: ['reason', 'summarize'],
  })
  assert.equal(proposed.ok, true)
  assert.equal(proposed.enabled, false)
  assert.equal(proposed.role, null)
  assert.equal(proposed.proposal.enabled, false)
  assert.equal(proposed.proposal.role, null)
  assert.equal(proposed.proposal.status, 'pending')
  assert.equal(proposed.operational, false)

  const accepted = registry.validateProposal({
    proposalId: proposed.proposal.id,
    validatorId: 'bob',
    accept: true,
  })
  assert.equal(accepted.ok, true)
  assert.equal(accepted.reason, 'advisory_accepted')
  assert.equal(accepted.proposal.status, 'advisory_accepted')
  assert.equal(accepted.proposal.enabled, false)
  assert.equal(accepted.proposal.role, null)
  assert.equal(accepted.enabled, false)
  assert.ok(accepted.proposal.inverse)
  assert.match(accepted.proposal.inverse.description, /Revoke advisory capability proposal/)

  const listed = listAgents()
  assert.equal(listed.agents.every((a) => a.enabled === false && a.role === null), true)
  assert.equal(registry.assertAllDisabled().ok, true)
  assert.equal(registry.snapshot().allDisabled, true)
  assert.equal(registry.snapshot().operational, false)
})

test('proposer cannot validate their own proposal', () => {
  const registry = createRegistry({ now: () => 20 })
  const proposed = registry.propose({
    agentId: 'kratt-01',
    proposerId: 'same-person',
    capabilities: ['inspect'],
  })
  const denied = registry.validateProposal({
    proposalId: proposed.proposal.id,
    validatorId: 'same-person',
  })
  assert.equal(denied.ok, false)
  assert.equal(denied.reason, 'self_approval_denied')
  assert.equal(denied.enabled, false)
  assert.equal(registry.getProposal(proposed.proposal.id).proposal.status, 'pending')
})

test('side file is a non-enabling catalog and stays empty on disk', () => {
  const catalog = loadProposalCatalog()
  assert.equal(catalog.ok, true)
  assert.equal(catalog.catalog.operational, false)
  assert.equal(catalog.catalog.enablesAgents, false)
  assert.deepEqual(catalog.catalog.proposals, [])
  const path = fileURLToPath(new URL('./capability-proposals.json', import.meta.url))
  const disk = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(disk.operational, false)
  assert.equal(disk.enablesAgents, false)
  assert.deepEqual(disk.proposals, [])
})

test('hostile proposal input fails closed without throw; token fields are rejected', () => {
  const registry = createRegistry({ now: () => 30, sink: createMemorySink() })
  const cyclic = { agentId: 'kratt-01', proposerId: 'a', capabilities: ['x'] }
  cyclic.self = cyclic
  for (const request of [undefined, null, [], new Proxy({ agentId: 'kratt-01' }, {}), cyclic]) {
    let result
    assert.doesNotThrow(() => {
      result = registry.propose(request)
    })
    assert.equal(result.ok, false)
    assert.equal(result.enabled, false)
    assert.equal(result.operational, false)
  }
  const secret = registry.propose({
    agentId: 'kratt-01',
    proposerId: 'a',
    capabilities: ['x'],
    token: 'ghp_notareal',
  })
  assert.equal(secret.ok, false)
  assert.equal(secret.reason, 'token_field_rejected')
})

test('unknown agent, missing proposer, and reject path stay disabled', () => {
  const registry = createRegistry({ now: () => 40 })
  assert.equal(registry.propose({ agentId: 'kratt-99', proposerId: 'a', capabilities: ['x'] }).reason, 'disabled_agent_required')
  assert.equal(registry.propose({ agentId: 'kratt-01', capabilities: ['x'] }).reason, 'proposer_required')
  const proposed = registry.propose({ agentId: 'kratt-02', proposerId: 'a', capabilities: ['x'] })
  const rejected = registry.validateProposal({
    proposalId: proposed.proposal.id,
    validatorId: 'b',
    reject: true,
  })
  assert.equal(rejected.ok, true)
  assert.equal(rejected.proposal.status, 'rejected')
  assert.equal(rejected.proposal.enabled, false)
  assert.equal(rejected.proposal.role, null)
  assert.equal(rejected.proposal.inverse, null)
})
