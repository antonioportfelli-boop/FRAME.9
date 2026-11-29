/**
 * Deterministic discrete-event simulation kernel.
 *
 * - Event queue: binary min-heap ordered by (time, priority, seq). `seq` is a
 *   monotonically increasing insertion counter, so ties are broken by schedule order
 *   and the ordering is total (no reliance on sort stability).
 * - Logical clock: integer `now`, only advanced by popping events. No wall clock.
 * - Budget: every processed event costs one tick; `run()` stops at `maxTicks` and
 *   reports `budget_exhausted` instead of silently overrunning.
 * - Trace digest: rolling sha256 chain, d_k = sha256(d_{k-1} | canonical(event) |
 *   canonical(entities after handling)). Same seed + same script => same digest.
 * - snapshot()/restore(): full plain-JSON state (clock, queue, entities, rng, digest,
 *   counters). Handlers are not serialised; they come from the named model.
 */
import { canonicalize, sha256Hex } from './api.mjs'
import { Rng } from './rng.mjs'

export const KERNEL_VERSION = 'kratt-sim-kernel/1'
const GENESIS = sha256Hex(KERNEL_VERSION)

function before(a, b) {
  if (a.time !== b.time) return a.time < b.time
  if (a.priority !== b.priority) return a.priority < b.priority
  return a.seq < b.seq
}

export class EventQueue {
  constructor(items = []) {
    this.h = []
    for (const e of items) this.push(e)
  }

  get size() {
    return this.h.length
  }

  peek() {
    return this.h[0]
  }

  push(e) {
    const h = this.h
    h.push(e)
    let i = h.length - 1
    while (i > 0) {
      const p = (i - 1) >> 1
      if (!before(h[i], h[p])) break
      ;[h[i], h[p]] = [h[p], h[i]]
      i = p
    }
  }

  pop() {
    const h = this.h
    if (h.length === 0) return undefined
    const top = h[0]
    const last = h.pop()
    if (h.length > 0) {
      h[0] = last
      let i = 0
      for (;;) {
        const l = 2 * i + 1
        const r = l + 1
        let m = i
        if (l < h.length && before(h[l], h[m])) m = l
        if (r < h.length && before(h[r], h[m])) m = r
        if (m === i) break
        ;[h[i], h[m]] = [h[m], h[i]]
        i = m
      }
    }
    return top
  }

  /** Canonical order independent of heap layout. */
  toSortedArray() {
    return [...this.h].sort((a, b) => (before(a, b) ? -1 : before(b, a) ? 1 : 0))
  }
}

const clone = (v) => JSON.parse(JSON.stringify(v))

export class Simulator {
  /**
   * @param {{ name: string, handlers: Record<string, Function> }} model
   * @param {{ seed?: string, entities?: object, rng?: Rng }} opts
   */
  constructor(model, { seed = '', entities = {}, rng } = {}) {
    this.model = model
    this.rng = rng ?? Rng.fromSeed(seed)
    this.now = 0
    this.seq = 0
    this.ticks = 0
    this.queue = new EventQueue()
    this.entities = clone(entities)
    this.digest = GENESIS
    this.traceLength = 0
  }

  schedule(time, type, payload = {}, priority = 0) {
    if (!Number.isSafeInteger(time) || time < this.now) throw new RangeError(`cannot schedule ${type} at ${time} (now=${this.now})`)
    if (!Number.isSafeInteger(priority)) throw new RangeError('priority must be an integer')
    this.queue.push({ time, priority, seq: this.seq++, type: String(type), payload: clone(payload) })
  }

  /** Process one event. Returns the event or undefined when the queue is empty. */
  step() {
    const ev = this.queue.pop()
    if (!ev) return undefined
    this.now = ev.time
    this.ticks++
    const handler = this.model.handlers[ev.type]
    if (typeof handler !== 'function' || !Object.hasOwn(this.model.handlers, ev.type)) {
      throw new TypeError(`no handler for event type ${ev.type}`)
    }
    handler(this, ev)
    this.digest = sha256Hex(`${this.digest}|${canonicalize(ev)}|${canonicalize(this.entities)}`)
    this.traceLength++
    return ev
  }

  /**
   * Run until the queue is empty, the next event is past `until`, or `maxTicks`
   * events have been processed in this call.
   */
  run({ until = Number.MAX_SAFE_INTEGER, maxTicks = Number.MAX_SAFE_INTEGER } = {}) {
    let used = 0
    for (;;) {
      const next = this.queue.peek()
      if (!next) return { reason: 'drained', ticks: used }
      if (next.time > until) return { reason: 'horizon', ticks: used }
      if (used >= maxTicks) return { reason: 'budget_exhausted', ticks: used }
      this.step()
      used++
    }
  }

  snapshot() {
    return clone({
      kernel: KERNEL_VERSION,
      model: this.model.name,
      now: this.now,
      seq: this.seq,
      ticks: this.ticks,
      digest: this.digest,
      traceLength: this.traceLength,
      entities: this.entities,
      queue: this.queue.toSortedArray(),
      rng: this.rng.getState(),
    })
  }

  static restore(model, snap) {
    if (!snap || snap.kernel !== KERNEL_VERSION || snap.model !== model.name) throw new TypeError('snapshot does not match kernel/model')
    const sim = new Simulator(model, { entities: snap.entities, rng: Rng.fromState(snap.rng) })
    sim.now = snap.now
    sim.seq = snap.seq
    sim.ticks = snap.ticks
    sim.digest = snap.digest
    sim.traceLength = snap.traceLength
    sim.queue = new EventQueue(clone(snap.queue))
    return sim
  }
}
