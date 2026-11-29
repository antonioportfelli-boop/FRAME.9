import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createTracer, renderTraceTree } from '../src/trace.mjs'

function clock() {
  let t = 0
  return { now: () => t, advance: (n) => (t += n) }
}

test('spans record start, end, status and duration on the logical clock', () => {
  const c = clock()
  const tr = createTracer({ now: c.now })
  const s = tr.startSpan('work', { traceId: 't1', attrs: { a: 1 } })
  c.advance(5)
  assert.equal(s.end('ok'), true)
  const [span] = tr.list()
  assert.deepEqual([span.name, span.status, span.startMs, span.endMs, span.durationMs], ['work', 'ok', 0, 5, 5])
  assert.equal(span.spanId, 'span_000001')
  assert.ok(Object.isFrozen(span))
})

test('ending twice is refused and events after end are ignored', () => {
  const tr = createTracer()
  const s = tr.startSpan('x')
  assert.equal(s.end('ok'), true)
  assert.equal(s.end('fail_closed'), false)
  assert.equal(s.addEvent('late'), false)
  assert.equal(s.setAttr('k', 1), false)
  assert.equal(tr.list()[0].status, 'ok')
})

test('invalid end statuses fall back to ok', () => {
  const tr = createTracer()
  tr.startSpan('x').end('exploded')
  assert.equal(tr.list()[0].status, 'ok')
})

test('attributes and events are redacted', () => {
  const tr = createTracer()
  const s = tr.startSpan('x', { attrs: { authorization: 'Bearer abc', note: 'ghp_abcdefghijklmnop12' } })
  s.addEvent('e', { apiKey: 'abc', text: 'sk-abcdefghijklmnop' })
  s.setAttr('cookie', 'session=1')
  s.end('ok', { attrs: { password: 'hunter2' } })
  const json = JSON.stringify(tr.list())
  assert.ok(!json.includes('Bearer abc'))
  assert.ok(!json.includes('ghp_abcdefghijklmnop12'))
  assert.ok(!json.includes('sk-abcdefghijklmnop'))
  assert.ok(!json.includes('hunter2'))
  assert.ok(!json.includes('session=1'))
})

test('child spans share the trace and form a tree', () => {
  const tr = createTracer()
  const root = tr.startSpan('root', { traceId: 'T' })
  const a = root.child('a')
  const b = a.child('b')
  b.end('ok')
  a.end('reject', { reason: 'denied_side_effect' })
  root.end('ok')
  tr.startSpan('other', { traceId: 'U' }).end('ok')
  const tree = tr.tree('T')
  assert.equal(tree.length, 1)
  assert.equal(tree[0].span.name, 'root')
  assert.equal(tree[0].children[0].span.name, 'a')
  assert.equal(tree[0].children[0].children[0].span.name, 'b')
  assert.deepEqual(tr.traceIds().sort(), ['T', 'U'])
  assert.equal(tr.byTrace('U').length, 1)
  const text = renderTraceTree(tree)
  assert.match(text, /^root \[ok\]/)
  assert.match(text, /\n {2}a \[reject:denied_side_effect\]/)
  assert.match(text, /\n {4}b \[ok\]/)
})

test('open spans are reported until ended', () => {
  const tr = createTracer()
  const s = tr.startSpan('x')
  assert.equal(tr.openSpans().length, 1)
  assert.equal(tr.stats().open, 1)
  assert.equal(renderTraceTree(tr.tree('trace_root')), 'x [open] open')
  s.end('ok')
  assert.equal(tr.openSpans().length, 0)
})

test('digest is stable for identical runs and changes with content', () => {
  const run = (name) => {
    const tr = createTracer()
    tr.startSpan(name, { traceId: 't' }).end('ok')
    return tr.digest()
  }
  assert.equal(run('a'), run('a'))
  assert.notEqual(run('a'), run('b'))
})

test('capacity drops oldest spans', () => {
  const tr = createTracer({ capacity: 3 })
  for (let i = 0; i < 5; i += 1) tr.startSpan(`s${i}`).end('ok')
  assert.deepEqual(tr.list().map((s) => s.name), ['s2', 's3', 's4'])
  assert.equal(tr.stats().dropped, 2)
})
