import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createTelemetry, createClock } from '../index.mjs'
import { createCardinalityGuard } from '../cardinality.mjs'
import { resourceLabel, catalogResource, normalizeLabels } from '../labels.mjs'
import { RESOURCE_CATALOG, OTHER_LABEL, OVERFLOW_LABEL, METRIC_NAMES } from '../constants.mjs'
import { HIGH_CARDINALITY_REPOS } from '../fixtures/calls.mjs'
import { flattenSnapshot } from '../metrics/snapshot.mjs'

describe('resource catalog', () => {
  it('maps known repos and site ids, and collapses strangers to other', () => {
    assert.equal(catalogResource('antonioportfelli-boop/FRAME.9'), 'frame9')
    assert.equal(resourceLabel('1082c1a5-9e71-43ca-a70d-cf4c1c30c942'), 'kratt_fabric')
    assert.equal(resourceLabel('someone/unknown-repo'), OTHER_LABEL)
    assert.equal(resourceLabel(''), OTHER_LABEL)
    assert.ok(Object.keys(RESOURCE_CATALOG).length >= 8)
  })

  it('drops forbidden and unknown label keys', () => {
    const labels = normalizeLabels({
      source: 'github',
      action: 'read',
      status: 'ok',
      reason: 'ok',
      authorization: 'drop-me',
      token: 'drop-me-too',
      repo: 'antonioportfelli-boop/FRAME.9',
      unexpected: 'drop-me',
    })
    assert.equal(labels.authorization, undefined)
    assert.equal(labels.token, undefined)
    assert.equal(labels.unexpected, undefined)
    assert.equal(labels.repo, undefined)
    assert.equal(labels.source, 'github')
    assert.equal(labels.resource, undefined)
  })
})

describe('cardinality guard', () => {
  it('admits until the ceiling, then collapses to __overflow__', () => {
    const guard = createCardinalityGuard({ maxSeriesPerMetric: 3 })
    const a = guard.admit('m', { source: 'github', resource: 'frame9' })
    const b = guard.admit('m', { source: 'netlify', resource: 'kratt_fabric' })
    const c = guard.admit('m', { source: 'openai', resource: 'other' })
    const d = guard.admit('m', { source: 'nx', resource: 'steel' })
    assert.equal(a.overflow, false)
    assert.equal(b.overflow, false)
    assert.equal(c.overflow, false)
    assert.equal(d.overflow, true)
    assert.equal(d.labels.resource, OVERFLOW_LABEL)
    assert.equal(guard.size('m'), 3)
  })

  it('prevents ephemeral repo ids from exploding the calls series', () => {
    const tel = createTelemetry({ seed: 'card', clock: createClock({ now: 0 }), maxSeriesPerMetric: 8 })
    for (const repo of HIGH_CARDINALITY_REPOS) {
      tel.record({
        source: 'github',
        action: 'read',
        status: 'ok',
        reason: 'ok',
        repo,
        durationMs: 3,
      })
    }
    const snap = tel.snapshot()
    const callPoints = flattenSnapshot(snap.metrics).filter((p) => p.name === METRIC_NAMES.callsTotal)
    // All unknown repos share the `other` resource label, so they must not
    // create one series per repo id.
    assert.ok(callPoints.length < HIGH_CARDINALITY_REPOS.length)
    assert.ok(callPoints.every((p) => p.labels.resource === OTHER_LABEL || p.labels.resource === OVERFLOW_LABEL || !p.labels.resource || p.labels.resource === 'other'))
    const text = tel.exportPrometheus()
    assert.ok(!text.includes('ephemeral-repo-000'))
    assert.ok(!text.includes('example-org'))
  })
})
