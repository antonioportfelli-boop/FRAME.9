/** nx control-plane fixtures: heartbeats and deny requests. */

export function heartbeat(overrides = {}) {
  return {
    agentId: 'steel-audit-guard',
    seq: 1,
    status: 'up',
    uptimeMs: 3_600_000,
    version: '1.0.0',
    checks: { 'nonce-store': 'pass', 'rate-limit': 'pass', audit: 'pass' },
    ...overrides,
  }
}

export function denyRequest(overrides = {}) {
  return {
    actorId: 'giga-orchestrator',
    requestedAction: 'deploy',
    reason: 'asked to publish preview to production',
    humanApproved: true,
    ...overrides,
  }
}
