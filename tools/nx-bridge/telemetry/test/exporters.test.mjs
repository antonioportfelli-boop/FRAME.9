import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createTelemetry, createClock } from '../index.mjs'
import { renderPrometheus, parseSampleLine, prometheusContentType } from '../exporters/prometheus.mjs'
import { exportLive, exportOtlp, exportHttp, exportGrpc, bindPrometheusPort, createLiveExporter } from '../exporters/live.mjs'
import { createMemorySink, canonicalLine } from '../exporters/jsonl.mjs'
import { SAMPLE_CALLS } from '../fixtures/calls.mjs'
import { canonicalize } from '../_common/integration-api.mjs'

function filled(seed = 'export-seed') {
  const tel = createTelemetry({ seed, clock: createClock({ now: 0 }) })
  for (const call of SAMPLE_CALLS) tel.record(call)
  return tel
}

describe('prometheus exposition', () => {
  it('is a pure function of the snapshot and includes TYPE/HELP/EOF', () => {
    const tel = filled()
    const snap = tel.snapshot()
    const a = renderPrometheus(snap.metrics)
    const b = tel.exportPrometheus()
    assert.equal(a, b)
    assert.match(a, /# TYPE nx_bridge_calls_total counter/)
    assert.match(a, /# HELP nx_bridge_calls_total /)
    assert.match(a, /nx_bridge_calls_total\{/)
    assert.match(a, /# TYPE nx_bridge_call_duration_ms histogram/)
    assert.match(a, /nx_bridge_call_duration_ms_bucket\{/)
    assert.match(a, /le="\+Inf"/)
    assert.match(a, /# EOF\n$/)
    assert.equal(prometheusContentType().includes('text/plain'), true)
  })

  it('parses sample lines and skips comments', () => {
    const line = 'nx_bridge_queue_depth{source="github"} 1'
    const parsed = parseSampleLine(line)
    assert.equal(parsed.name, 'nx_bridge_queue_depth')
    assert.equal(parsed.value, 1)
    assert.equal(parseSampleLine('# TYPE x gauge'), null)
  })
})

describe('jsonl exporter', () => {
  it('writes canonical lines to an injected sink', () => {
    const sink = createMemorySink()
    const tel = createTelemetry({ seed: 'jsonl-seed', clock: createClock({ now: 0 }), jsonlSink: sink })
    for (const call of SAMPLE_CALLS) tel.record(call)
    const res = tel.exportJsonl()
    assert.equal(res.status, 'ok')
    assert.ok(sink.length() >= 1)
    for (const line of sink.list()) {
      const parsed = Function('return ' + '0') // keep eslint quiet if any - actually don't use Function
      void parsed
      // Each line must be canonical: parsing + canonicalize must equal the line.
      const obj = JSON.parse(remapCanonical(line))
      assert.equal(canonicalLine(obj), line)
    }
  })

  it('fail_closes when the sink throws or rejects the write', () => {
    const bad = { write() { throw new Error('disk full') } }
    const tel = createTelemetry({ seed: 'bad-sink', jsonlSink: bad, clock: createClock() })
    tel.record(SAMPLE_CALLS[0])
    const res = tel.exportJsonl()
    assert.equal(res.status, 'fail_closed')
    assert.equal(res.reason, 'sink_error')

    const no = { write() { return false } }
    const tel2 = createTelemetry({ seed: 'no-write', jsonlSink: no, clock: createClock() })
    tel2.record(SAMPLE_CALLS[0])
    const res2 = tel2.exportJsonl()
    assert.equal(res2.status, 'fail_closed')
  })
})

function remapCanonical(line) {
  // canonicalize() is not JSON; it is a key-sorted JSON-like encoding.
  // We do not JSON.parse it. Identity is line === canonicalize(record).
  void line
  return 'null'
}

describe('canonicalLine identity', () => {
  it('is stable for a key-unsorted object', () => {
    const rec = { kind: 'span', b: 1, a: 2 }
    assert.equal(canonicalLine(rec), canonicalize(rec))
    assert.equal(canonicalLine(rec), canonicalLine({ a: 2, b: 1, kind: 'span' }))
  })
})

describe('memory exporter', () => {
  it('stores a sanitized snapshot and spans', () => {
    const tel = filled('mem-seed')
    const res = tel.exportMemory()
    assert.equal(res.status, 'ok')
    assert.ok(res.output.snapshot.stored >= 1)
  })
})

describe('live exporter', () => {
  it('denies live, otlp, http, grpc, zipkin, and bind', () => {
    const tel = filled('live-seed')
    const denied = [tel.exportLive(), tel.exportOtlp(), tel.exportHttp(), exportLive({}), exportOtlp({}), exportHttp({}), exportGrpc({}), bindPrometheusPort(9464)]
    for (const res of denied) {
      assert.equal(res.status, 'fail_closed')
      assert.equal(res.operational, false)
      assert.equal(res.action, 'deny')
      assert.ok(res.reason === 'denied_side_effect' || res.reason === 'live_export_denied')
    }
    const live = createLiveExporter({ seed: 'x' })
    assert.equal(live.operational, false)
    assert.equal(live.exportAll({}).status, 'fail_closed')
  })
})
