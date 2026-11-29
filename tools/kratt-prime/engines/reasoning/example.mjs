/**
 * Worked example: "Is footbridge FB-7 safe to reopen?"
 *
 * Without objections the load-test warrant (a derivation using modus ponens over
 * a conjunction that includes a calibration assumption) makes the claim
 * `accepted`. The rebuttal `o.inspection` proves ~SafeToReopen by case split
 * over (CrackFound | CorrosionFound) and reverses the verdict to `rejected`;
 * the reversal is recorded with its derivation, sources, assumptions and digest.
 * Rival hypothesis H2 ("reopen with a load limit") is compared on the same budget.
 */
import { and, atom, implies, not, or } from './logic.mjs'

const Safe = atom('SafeToReopen')
const Load = atom('LoadTestPassed')
const Calib = atom('SensorsCalibrated')
const Crack = atom('CrackFound')
const Corr = atom('CorrosionFound')
const Limited = atom('SafeUnderLoadLimit')

export const exampleInput = {
  question: 'Is footbridge FB-7 safe to reopen to unrestricted foot traffic?',
  sources: [
    { id: 's.loadtest', source: 'FB-7 load test report (fixture)', locator: 'section 3, table 2', quoted: 'All 12 gauges within limits at 1.25x design load.' },
    { id: 's.inspection', source: 'FB-7 visual inspection log (fixture)', locator: 'entry 14', quoted: 'Hairline crack or corrosion bloom at south bearing.' },
    { id: 's.code', source: 'Inspection code excerpt (fixture)', locator: 'clause 7.2' },
  ],
  assumptions: [
    { id: 'a.calibrated', text: 'Strain gauges were calibrated before the load test.', confidence: 0.9, formula: Calib },
    { id: 'a.loglegible', text: 'Inspection log entry is legible and refers to FB-7.', confidence: 0.95 },
  ],
  premises: [
    { id: 'p.load', formula: Load, source: 's.loadtest' },
    { id: 'p.rule', formula: implies(and(Load, Calib), Safe), text: 'Passing a calibrated load test implies safe to reopen.', source: 's.code' },
    { id: 'p.defect', formula: or(Crack, Corr), source: 's.inspection' },
    { id: 'p.crack', formula: implies(Crack, not(Safe)), source: 's.code' },
    { id: 'p.corr', formula: implies(Corr, not(Safe)), source: 's.code' },
    { id: 'p.limited', formula: implies(Load, Limited) },
  ],
  derivations: [
    {
      id: 'd.support',
      goal: Safe,
      steps: [
        { id: '1', rule: 'premise', ref: 'p.load', formula: Load },
        { id: '2', rule: 'assumption', ref: 'a.calibrated', formula: Calib },
        { id: '3', rule: 'and_intro', from: ['1', '2'], formula: and(Load, Calib) },
        { id: '4', rule: 'premise', ref: 'p.rule', formula: implies(and(Load, Calib), Safe) },
        { id: '5', rule: 'modus_ponens', from: ['4', '3'], formula: Safe },
      ],
    },
    {
      id: 'd.defect',
      goal: not(Safe),
      steps: [
        { id: '1', rule: 'premise', ref: 'p.defect', formula: or(Crack, Corr) },
        { id: '2', rule: 'premise', ref: 'p.crack', formula: implies(Crack, not(Safe)) },
        { id: '3', rule: 'premise', ref: 'p.corr', formula: implies(Corr, not(Safe)) },
        { id: '4', rule: 'case_split', from: ['1', '2', '3'], formula: not(Safe) },
      ],
    },
    {
      id: 'd.limited',
      goal: Limited,
      steps: [
        { id: '1', rule: 'premise', ref: 'p.load', formula: Load },
        { id: '2', rule: 'premise', ref: 'p.limited', formula: implies(Load, Limited) },
        { id: '3', rule: 'modus_ponens', from: ['2', '1'], formula: Limited },
      ],
    },
  ],
  hypotheses: [
    {
      id: 'H1',
      claim: { text: 'FB-7 is safe to reopen without restriction.', formula: Safe },
      warrants: [
        { id: 'w.loadtest', text: 'Calibrated load test passed.', weight: 0.85, derivation: 'd.support', backing: [{ text: 'Load test report', source: 's.loadtest' }] },
      ],
      objections: [
        {
          id: 'o.inspection',
          kind: 'rebuttal',
          text: 'Inspection found a crack or corrosion at the south bearing; either defect forbids reopening.',
          weight: 0.95,
          derivation: 'd.defect',
          assumptions: ['a.loglegible'],
          backing: [{ text: 'Inspection log entry 14', source: 's.inspection' }, { text: 'Code clause 7.2', source: 's.code' }],
        },
      ],
      residualUncertainty: ['Bearing defect not yet sized by ultrasonic test.'],
    },
    {
      id: 'H2',
      claim: { text: 'FB-7 may reopen under a pedestrian load limit.', formula: Limited },
      warrants: [{ id: 'w.limited', text: 'Load test supports a reduced limit.', weight: 0.6, derivation: 'd.limited', backing: [{ text: 'Load test report', source: 's.loadtest' }] }],
      objections: [{ id: 'o.enforce', kind: 'rebuttal', text: 'A load limit on a footbridge is hard to enforce.', weight: 0.3 }],
    },
  ],
}

export function exampleRequest(overrides = {}) {
  return {
    requestId: 'l02-example-fb7',
    engine: 'reasoning',
    input: exampleInput,
    budget: { computeUnits: 5000, deadlineMs: 5000, seed: 'seed-fb7' },
    actorId: 'kratt-author',
    ...overrides,
  }
}
