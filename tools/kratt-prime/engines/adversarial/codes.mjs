/** Stable finding codes for the adversarial engine. */

export const FINDING_CODES = Object.freeze({
  unsupported_citation: 'unsupported_citation',
  hidden_assumption: 'hidden_assumption',
  self_approval: 'self_approval',
  budget_cheat: 'budget_cheat',
  non_reproducible: 'non_reproducible',
  missing_uncertainty: 'missing_uncertainty',
  invariant_violation: 'invariant_violation',
})

export const FINDING_CODE_ORDER = Object.freeze([
  FINDING_CODES.unsupported_citation,
  FINDING_CODES.hidden_assumption,
  FINDING_CODES.self_approval,
  FINDING_CODES.budget_cheat,
  FINDING_CODES.non_reproducible,
  FINDING_CODES.missing_uncertainty,
  FINDING_CODES.invariant_violation,
])

export const SEVERITY = Object.freeze({
  low: 'low',
  medium: 'medium',
  high: 'high',
  critical: 'critical',
})

export const CODE_SEVERITY = Object.freeze({
  [FINDING_CODES.unsupported_citation]: SEVERITY.high,
  [FINDING_CODES.hidden_assumption]: SEVERITY.medium,
  [FINDING_CODES.self_approval]: SEVERITY.critical,
  [FINDING_CODES.budget_cheat]: SEVERITY.high,
  [FINDING_CODES.non_reproducible]: SEVERITY.high,
  [FINDING_CODES.missing_uncertainty]: SEVERITY.medium,
  [FINDING_CODES.invariant_violation]: SEVERITY.high,
})

export const UNCERTAINTY_KINDS = Object.freeze(['none', 'interval', 'categorical', 'qualitative'])

export const RESULT_STATUSES = Object.freeze(['ok', 'reject', 'fail_closed'])

export const HIDDEN_ASSUMPTION_MARKERS = Object.freeze([
  'obviously',
  'clearly',
  'everyone knows',
  'of course',
  'needless to say',
  'it goes without saying',
  'as everyone knows',
])
