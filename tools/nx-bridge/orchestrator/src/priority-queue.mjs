/**
 * Stable binary min-heap plus a multi-lane priority queue.
 *
 * Ordering inside a lane is (key ascending, insertion sequence ascending), so
 * equal keys are FIFO. The multi-lane queue keeps one heap per priority lane
 * with a per-lane capacity and exposes lane sizes for the scheduler.
 */
import { PRIORITY_LANES } from './events.mjs'

export function createHeap(compare) {
  const cmp = typeof compare === 'function' ? compare : (a, b) => (a < b ? -1 : a > b ? 1 : 0)
  const items = []
  let insertion = 0

  function less(i, j) {
    const c = cmp(items[i].value, items[j].value)
    if (c !== 0) return c < 0
    return items[i].seq < items[j].seq
  }

  function swap(i, j) {
    const t = items[i]
    items[i] = items[j]
    items[j] = t
  }

  function up(i) {
    let k = i
    while (k > 0) {
      const parent = (k - 1) >> 1
      if (!less(k, parent)) break
      swap(k, parent)
      k = parent
    }
  }

  function down(i) {
    let k = i
    const n = items.length
    for (;;) {
      const l = 2 * k + 1
      const r = l + 1
      let m = k
      if (l < n && less(l, m)) m = l
      if (r < n && less(r, m)) m = r
      if (m === k) break
      swap(k, m)
      k = m
    }
  }

  return Object.freeze({
    push(value) {
      insertion += 1
      items.push({ value, seq: insertion })
      up(items.length - 1)
      return items.length
    },
    pop() {
      if (items.length === 0) return undefined
      const top = items[0].value
      const last = items.pop()
      if (items.length > 0) {
        items[0] = last
        down(0)
      }
      return top
    },
    peek: () => (items.length ? items[0].value : undefined),
    size: () => items.length,
    /** Remove every item matching `pred`; returns removed values in heap-pop order. */
    removeWhere(pred) {
      const kept = []
      const removed = []
      for (const it of items) (pred(it.value) ? removed : kept).push(it)
      items.length = 0
      for (const it of kept) items.push(it)
      for (let i = (items.length >> 1) - 1; i >= 0; i -= 1) down(i)
      removed.sort((a, b) => cmp(a.value, b.value) || a.seq - b.seq)
      return removed.map((it) => it.value)
    },
    /** Sorted snapshot without mutating the heap. */
    toSortedArray() {
      return items
        .slice()
        .sort((a, b) => cmp(a.value, b.value) || a.seq - b.seq)
        .map((it) => it.value)
    },
  })
}

const DEFAULT_CAPACITY = Object.freeze({ critical: 256, high: 1024, normal: 2048, low: 2048 })

/**
 * @param {{ capacity?: Partial<Record<string, number>>, keyOf?: (item:any)=>number }} [opts]
 * keyOf defaults to item.tsMs then item.enqueueSeq so lanes drain oldest-first.
 */
export function createPriorityQueue(opts = {}) {
  const capacity = { ...DEFAULT_CAPACITY }
  if (opts.capacity && typeof opts.capacity === 'object') {
    for (const lane of PRIORITY_LANES) {
      const n = Number(opts.capacity[lane])
      if (Number.isInteger(n) && n >= 0) capacity[lane] = n
    }
  }
  const keyOf = typeof opts.keyOf === 'function' ? opts.keyOf : (item) => Number(item?.notBeforeMs ?? item?.tsMs ?? 0)
  const lanes = Object.fromEntries(PRIORITY_LANES.map((lane) => [lane, createHeap((a, b) => keyOf(a) - keyOf(b))]))

  function enqueue(item, lane) {
    if (!PRIORITY_LANES.includes(lane)) return { ok: false, reason: 'malformed_input' }
    if (lanes[lane].size() >= capacity[lane]) return { ok: false, reason: 'queue_full' }
    lanes[lane].push(item)
    return { ok: true, lane, depth: lanes[lane].size() }
  }

  function dequeue(lane) {
    if (!PRIORITY_LANES.includes(lane)) return undefined
    return lanes[lane].pop()
  }

  function sizes() {
    return Object.fromEntries(PRIORITY_LANES.map((lane) => [lane, lanes[lane].size()]))
  }

  function total() {
    let n = 0
    for (const lane of PRIORITY_LANES) n += lanes[lane].size()
    return n
  }

  /** Lanes whose head item is ready at `nowMs`. */
  function readyLanes(nowMs) {
    return PRIORITY_LANES.filter((lane) => {
      const head = lanes[lane].peek()
      return head !== undefined && keyOf(head) <= nowMs
    })
  }

  /** Earliest key among lane heads, or null when empty. */
  function nextReadyAt() {
    let best = null
    for (const lane of PRIORITY_LANES) {
      const head = lanes[lane].peek()
      if (head !== undefined) {
        const k = keyOf(head)
        if (best === null || k < best) best = k
      }
    }
    return best
  }

  return Object.freeze({
    enqueue,
    dequeue,
    peek: (lane) => lanes[lane]?.peek(),
    sizes,
    total,
    readyLanes,
    nextReadyAt,
    capacity: () => ({ ...capacity }),
    removeWhere(pred) {
      const out = []
      for (const lane of PRIORITY_LANES) out.push(...lanes[lane].removeWhere(pred))
      return out
    },
    snapshot: () => Object.fromEntries(PRIORITY_LANES.map((lane) => [lane, lanes[lane].toSortedArray()])),
  })
}
