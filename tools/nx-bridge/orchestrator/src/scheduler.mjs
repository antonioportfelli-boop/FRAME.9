/**
 * Deterministic scheduler over the multi-lane priority queue.
 *
 * Modes:
 *  - 'strict': always take the highest-priority ready lane.
 *  - 'weighted' (default): `critical` is always taken first when ready; the
 *    other ready lanes are chosen by a seeded weighted draw. A lane skipped
 *    `maxSkips` times in a row while ready is forced next (starvation guard).
 *
 * The same seed and the same enqueue sequence always yield the same order.
 * When nothing is ready but items are delayed (notBeforeMs in the future), the
 * scheduler advances the logical clock to the earliest ready time.
 */
import { PRIORITY_LANES } from './events.mjs'

export const DEFAULT_WEIGHTS = Object.freeze({ critical: 0, high: 8, normal: 4, low: 1 })

export function createScheduler({ queue, rng, clock, mode = 'weighted', weights = DEFAULT_WEIGHTS, maxSkips = 6 } = {}) {
  if (!queue || !rng || !clock) {
    return Object.freeze({
      next: () => null,
      mode: 'invalid',
      stats: () => ({ picks: 0, forced: 0, idleAdvances: 0, byLane: {} }),
      history: () => [],
    })
  }
  const w = { ...DEFAULT_WEIGHTS }
  for (const lane of PRIORITY_LANES) {
    const n = Number(weights?.[lane])
    if (Number.isFinite(n) && n >= 0) w[lane] = n
  }
  const skips = Object.fromEntries(PRIORITY_LANES.map((l) => [l, 0]))
  const guard = Number.isInteger(maxSkips) && maxSkips > 0 ? maxSkips : 6
  const effectiveMode = mode === 'strict' ? 'strict' : 'weighted'
  const byLane = Object.fromEntries(PRIORITY_LANES.map((l) => [l, 0]))
  const history = []
  let picks = 0
  let forced = 0
  let idleAdvances = 0

  function chooseLane(ready) {
    if (ready.length === 0) return null
    if (effectiveMode === 'strict' || ready.includes('critical')) return { lane: ready.includes('critical') ? 'critical' : ready[0], forced: false }
    const starving = ready.filter((l) => skips[l] >= guard)
    if (starving.length) {
      // Most-skipped first; ties by lane order.
      starving.sort((a, b) => skips[b] - skips[a] || PRIORITY_LANES.indexOf(a) - PRIORITY_LANES.indexOf(b))
      return { lane: starving[0], forced: true }
    }
    const idx = rng.weighted(ready.map((l) => (w[l] > 0 ? w[l] : 0)))
    if (idx < 0) return { lane: ready[0], forced: false }
    return { lane: ready[idx], forced: false }
  }

  function next() {
    if (queue.total() === 0) return null
    let ready = queue.readyLanes(clock.now())
    if (ready.length === 0) {
      const at = queue.nextReadyAt()
      if (at === null) return null
      clock.advanceTo(at)
      idleAdvances += 1
      ready = queue.readyLanes(clock.now())
      if (ready.length === 0) return null
    }
    const choice = chooseLane(ready)
    if (!choice) return null
    for (const lane of ready) skips[lane] = lane === choice.lane ? 0 : skips[lane] + 1
    const item = queue.dequeue(choice.lane)
    if (item === undefined) return null
    picks += 1
    byLane[choice.lane] += 1
    if (choice.forced) forced += 1
    history.push({ pick: picks, lane: choice.lane, forced: choice.forced, atMs: clock.now(), id: item?.event?.id ?? item?.id ?? null })
    return { lane: choice.lane, item, forced: choice.forced }
  }

  return Object.freeze({
    next,
    mode: effectiveMode,
    weights: Object.freeze({ ...w }),
    stats: () => ({ picks, forced, idleAdvances, byLane: { ...byLane } }),
    history: () => history.map((h) => ({ ...h })),
  })
}
