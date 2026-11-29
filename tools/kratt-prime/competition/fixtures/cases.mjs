/**
 * Fixture case set. `public` is all a competitor may see. `hidden.realized` is the
 * observed outcome per candidate, visible only to the blind judge.
 */
const c = (id, unitCost, floorCost, customerValue, scale, reliability) => ({ id, unitCost, floorCost, customerValue, scale, reliability })

export const FIXTURE_CASES = Object.freeze([
  {
    id: 'launch-cost',
    public: { candidates: [c('reusable', 60, 12, 90, 10, 0.9), c('expendable', 100, 70, 95, 10, 0.97), c('rideshare', 40, 30, 50, 30, 0.8)] },
    hidden: { realized: { reusable: 410, expendable: 120, rideshare: 300 } },
  },
  {
    id: 'fulfilment',
    public: { candidates: [c('regional-hubs', 8, 5, 20, 400, 0.98), c('drone-direct', 12, 2, 22, 100, 0.75), c('pickup-lockers', 5, 4, 12, 300, 0.95)] },
    hidden: { realized: { 'regional-hubs': 4200, 'drone-direct': 600, 'pickup-lockers': 2100 } },
  },
  {
    id: 'battery-cell',
    public: { candidates: [c('dry-electrode', 90, 30, 140, 50, 0.86), c('incumbent-cell', 110, 95, 150, 60, 0.99), c('solid-state', 200, 40, 260, 5, 0.7)] },
    hidden: { realized: { 'dry-electrode': 2600, 'incumbent-cell': 2200, 'solid-state': 150 } },
  },
  {
    id: 'support-channel',
    public: { candidates: [c('self-serve', 1, 0.5, 4, 5000, 0.9), c('human-agents', 6, 5.5, 9, 4000, 0.99), c('hybrid-triage', 3, 1, 7, 4500, 0.95)] },
    hidden: { realized: { 'self-serve': 9000, 'human-agents': 6500, 'hybrid-triage': 15500 } },
  },
])
