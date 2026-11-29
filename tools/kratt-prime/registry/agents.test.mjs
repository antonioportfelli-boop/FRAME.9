import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { listAgents, getAgent, assertAllDisabled, loadAgentsDocument, EXPECTED_AGENT_COUNT } from './agents.mjs'

test('registry lists exactly 15 disabled agents with role null', () => {
  const listed = listAgents()
  assert.equal(listed.ok, true)
  assert.equal(listed.operational, false)
  assert.equal(listed.count, 15)
  assert.equal(listed.count, EXPECTED_AGENT_COUNT)
  assert.equal(listed.agents.length, 15)
  assert.equal(new Set(listed.agents.map((a) => a.id)).size, 15)
  for (let i = 0; i < 15; i++) {
    const agent = listed.agents[i]
    assert.equal(agent.id, `kratt-${String(i + 1).padStart(2, '0')}`)
    assert.equal(agent.enabled, false)
    assert.equal(agent.role, null)
    assert.equal(agent.operational, false)
    assert.equal(agent.self_approval, false)
    assert.equal(agent.independent_validation_required, true)
    assert.equal(Object.isFrozen(agent), true)
  }
  assert.equal(assertAllDisabled().ok, true)
})

test('getAgent returns disabled slots and fails closed on unknown or hostile ids', () => {
  const found = getAgent('kratt-07')
  assert.equal(found.ok, true)
  assert.equal(found.agent.enabled, false)
  assert.equal(found.agent.role, null)
  assert.equal(found.operational, false)
  let missing
  assert.doesNotThrow(() => {
    missing = getAgent('kratt-99')
  })
  assert.equal(missing.ok, false)
  assert.equal(getAgent('').ok, false)
  assert.equal(getAgent(null).ok, false)
})

test('agents.json is read only and still contains fifteen disabled role-null slots', () => {
  const loaded = loadAgentsDocument()
  assert.equal(loaded.ok, true)
  assert.equal(loaded.document.agents.length, 15)
  for (const agent of loaded.document.agents) {
    assert.equal(agent.enabled, false)
    assert.equal(agent.role, null)
  }
  const path = fileURLToPath(new URL('../agents.json', import.meta.url))
  const disk = JSON.parse(readFileSync(path, 'utf8'))
  assert.deepEqual(disk, loaded.document)
})

test('malformed documents fail closed without throw', () => {
  let result
  assert.doesNotThrow(() => {
    result = listAgents({
      readFileSync() {
        return '{"agents":[]}'
      },
    })
  })
  assert.equal(result.ok, false)
  assert.equal(result.operational, false)
  assert.doesNotThrow(() =>
    listAgents({
      readFileSync() {
        throw new Error('nope')
      },
    }),
  )
})
