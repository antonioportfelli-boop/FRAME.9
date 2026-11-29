import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createTelemetry, createClock, canonicalize } from '../index.mjs'
import { SAMPLE_CALLS } from '../fixtures/calls.mjs'
import { digestSnapshot } from '../metrics/snapshot.mjs'

function run(seed) {
  const tel = createTelemetry({ seed, clock: createClock({ now: 0, step: 1 }) })
  for (const c of SAMPLE_CALLS) tel.record({ ...c })
  const snap = tel.snapshot()
  const prometheus = tel.exportPrometheus()
  const jsonl = tel.exportJsonl()
  assert.equal(jsonl.status, 'ok')
  return {
    digest: snap.digest,
    metricsDigest: digestSnapshot(snap.metrics),
    prometheus,
    jsonl: tel.jsonlSink.text(),
    spanDigests: snap.spans.map((s) => s.digest),
    eventCanon: canonicalize(snap.events.map((e) => ({ ...e, spanId: e.spanId, traceId: e.traceId }))),
  }
}

describe('determinism', () => {
  it('same seed plus same calls yields byte-identical exports', () => {
    const a = run('det-seed-1')
    const b = run('det-seed-1')
    assert.equal(a.digest, b.digest)
    assert.equal(a.metricsDigest, b.metricsDigest)
    assert.equal(a.prometheus, b.prometheus)
    assert.equal(a.jsonl, b.jsonl)
    assert.deepEqual(a.spanDigests, b.spanDigests)
    assert.equal(a.eventCanon, b.eventCanon)
  })

  it('a different seed changes span ids but not metric counts', () => {
    const a = run('det-seed-1')
    const c = run('det-seed-2')
    assert.notEqual(a.spanDigests[0], c.spanDigests[0])
    assert.equal(a.prometheus.split('\n').filter((l) => l.startsWith('nx_bridge_calls_total')).length, c.prometheus.split('\n').filter((l) => l.startsWith('nx_bridge_calls_total')).length)
  })
})
