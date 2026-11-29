/**
 * Fixture models for the simulation kernel. All state is integer counts.
 *
 * bounded_queue: single server, capacity K (waiting + in service). Inter-arrival
 *   gap = 1 + int(arrivalSpread), service time = 1 + int(serviceSpread). Arrivals
 *   that find the system full are dropped. Script events: `burst {count}` injects
 *   arrivals, `close {}` stops the arrival stream.
 *
 * sir: stochastic SIR compartment model as a jump chain on integer ticks. At each
 *   `transition` the next event is an infection with weight beta*S*I or a recovery
 *   with weight gamma*I*N (beta, gamma in per-mille), chosen with Rng.int; the
 *   holding time is 1 + int(timeSpread) ticks (not calibrated exponential time).
 *   Script events: `vaccinate {count}` moves S->R, `import {count}` moves S->I.
 */

const U32 = 4294967296

/** Integer weighted choice of index; weights are non-negative safe integers. */
export function weightedPick(rng, weights) {
  let w = weights.slice()
  let total = w.reduce((a, b) => a + b, 0)
  if (total <= 0) return -1
  // Scale down deterministically until the total fits Rng.int's 2^32 range.
  while (total > U32) {
    w = w.map((x) => (x > 0 ? Math.max(1, Math.floor(x / 2)) : 0))
    total = w.reduce((a, b) => a + b, 0)
  }
  let r = rng.int(total)
  for (let i = 0; i < w.length; i++) {
    if (r < w[i]) return i
    r -= w[i]
  }
  return w.length - 1
}

const intIn = (v, lo, hi) => Number.isSafeInteger(v) && v >= lo && v <= hi

function admit(sim) {
  const q = sim.entities.queue
  q.arrived++
  if (q.waiting + q.inService >= q.capacity) {
    q.dropped++
    return
  }
  if (q.inService === 0) {
    q.inService = 1
    sim.schedule(sim.now + 1 + sim.rng.int(q.serviceSpread), 'departure')
  } else {
    q.waiting++
    if (q.waiting > q.maxWaiting) q.maxWaiting = q.waiting
  }
}

export const boundedQueue = Object.freeze({
  name: 'bounded_queue',
  params: { capacity: [1, 10000], arrivalSpread: [1, 100000], serviceSpread: [1, 100000] },
  scriptTypes: { burst: [1, 10000], close: null },
  init(sim, p) {
    sim.entities = { queue: { ...p, open: true, waiting: 0, inService: 0, arrived: 0, served: 0, dropped: 0, maxWaiting: 0 } }
    sim.schedule(0, 'arrival')
  },
  handlers: Object.freeze({
    arrival(sim) {
      const q = sim.entities.queue
      if (!q.open) return
      admit(sim)
      sim.schedule(sim.now + 1 + sim.rng.int(q.arrivalSpread), 'arrival')
    },
    departure(sim) {
      const q = sim.entities.queue
      q.served++
      if (q.waiting > 0) {
        q.waiting--
        sim.schedule(sim.now + 1 + sim.rng.int(q.serviceSpread), 'departure')
      } else {
        q.inService = 0
      }
    },
    burst(sim, ev) {
      for (let i = 0; i < ev.payload.count; i++) admit(sim)
    },
    close(sim) {
      sim.entities.queue.open = false
    },
  }),
  invariants(e) {
    const q = e.queue
    return [
      ['capacity_respected', q.waiting + q.inService <= q.capacity && q.maxWaiting < q.capacity],
      ['customers_conserved', q.arrived === q.served + q.dropped + q.waiting + q.inService],
      ['non_negative_counts', [q.waiting, q.inService, q.arrived, q.served, q.dropped].every((x) => x >= 0)],
    ]
  },
})

function scheduleTransition(sim) {
  const c = sim.entities.sir
  if (c.I > 0 && !c.pending) {
    c.pending = true
    sim.schedule(sim.now + 1 + sim.rng.int(c.timeSpread), 'transition')
  }
}

export const sir = Object.freeze({
  name: 'sir',
  params: { population: [1, 100000], initialInfected: [0, 100000], beta: [0, 1000], gamma: [0, 1000], timeSpread: [1, 1000] },
  scriptTypes: { vaccinate: [1, 100000], import: [1, 100000] },
  validate(p) {
    return p.initialInfected <= p.population
  },
  init(sim, p) {
    sim.entities = {
      sir: { N: p.population, S: p.population - p.initialInfected, I: p.initialInfected, R: 0, beta: p.beta, gamma: p.gamma, timeSpread: p.timeSpread, peakI: p.initialInfected, peakAt: 0, infections: 0, recoveries: 0, pending: false },
    }
    scheduleTransition(sim)
  },
  handlers: Object.freeze({
    transition(sim) {
      const c = sim.entities.sir
      c.pending = false
      const pick = weightedPick(sim.rng, [c.beta * c.S * c.I, c.gamma * c.I * c.N])
      if (pick === 0) {
        c.S--
        c.I++
        c.infections++
        if (c.I > c.peakI) {
          c.peakI = c.I
          c.peakAt = sim.now
        }
      } else if (pick === 1) {
        c.I--
        c.R++
        c.recoveries++
      } else {
        return // beta=gamma=0: frozen epidemic, nothing further happens
      }
      scheduleTransition(sim)
    },
    vaccinate(sim, ev) {
      const c = sim.entities.sir
      const k = Math.min(ev.payload.count, c.S)
      c.S -= k
      c.R += k
    },
    import(sim, ev) {
      const c = sim.entities.sir
      const k = Math.min(ev.payload.count, c.S)
      c.S -= k
      c.I += k
      if (c.I > c.peakI) {
        c.peakI = c.I
        c.peakAt = sim.now
      }
      scheduleTransition(sim)
    },
  }),
  invariants(e) {
    const c = e.sir
    return [
      ['population_conserved', c.S + c.I + c.R === c.N],
      ['non_negative_counts', c.S >= 0 && c.I >= 0 && c.R >= 0],
      ['peak_bounds_current', c.peakI >= c.I && c.peakI <= c.N],
    ]
  },
})

export const MODELS = Object.freeze({ bounded_queue: boundedQueue, sir })

export function validateParams(model, params) {
  if (!params || typeof params !== 'object' || Array.isArray(params)) return 'params_not_object'
  const keys = Object.keys(params)
  for (const k of keys) if (!Object.hasOwn(model.params, k)) return `unknown_param:${k}`
  for (const [k, [lo, hi]] of Object.entries(model.params)) {
    if (!intIn(params[k], lo, hi)) return `bad_param:${k}`
  }
  if (model.validate && !model.validate(params)) return 'params_inconsistent'
  return null
}

export function validateScript(model, script, horizon) {
  if (script === undefined) return null
  if (!Array.isArray(script) || script.length > 1000) return 'bad_script'
  for (const ev of script) {
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return 'bad_script_event'
    for (const k of Object.keys(ev)) if (!['at', 'type', 'payload'].includes(k)) return `bad_script_key:${k}`
    if (!intIn(ev.at, 0, horizon)) return 'bad_script_time'
    if (typeof ev.type !== 'string' || !Object.hasOwn(model.scriptTypes, ev.type)) return 'bad_script_type'
    const range = model.scriptTypes[ev.type]
    const payload = ev.payload ?? {}
    if (typeof payload !== 'object' || Array.isArray(payload)) return 'bad_script_payload'
    const pk = Object.keys(payload)
    if (range === null) {
      if (pk.length) return 'bad_script_payload'
    } else if (pk.length !== 1 || !intIn(payload.count, range[0], range[1])) {
      return 'bad_script_payload'
    }
  }
  return null
}
