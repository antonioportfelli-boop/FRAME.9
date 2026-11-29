/** Frozen telemetry constants for nx-bridge. No network. No env reads. */
export const TELEMETRY_API_VERSION = 'nx-integration/v1'
export const TELEMETRY_KIND = 'nx-bridge-telemetry'
export const OPERATIONAL = false

export const SOURCES = Object.freeze(['github', 'netlify', 'openai', 'nx'])
export const ACTIONS = Object.freeze(['read', 'preview_meta', 'complete', 'deny'])
export const STATUSES = Object.freeze(['ok', 'reject', 'fail_closed'])
export const MODES = Object.freeze(['mock', 'denied', 'fail_closed', 'injected'])

export const RESULT_CLASSES = Object.freeze([
  'success',
  'client_error',
  'denied',
  'fail_closed',
  'timeout',
  'mock',
])

/** Label keys that may appear on exported metric series. Everything else is dropped. */
export const ALLOWED_LABEL_KEYS = Object.freeze([
  'source',
  'action',
  'status',
  'reason',
  'mode',
  'resource',
  'result_class',
  'model',
  'le',
  'quantile',
  'metric',
  'label',
])

/** Finite value allow-lists. Unknown values collapse to OTHER_LABEL. */
export const LABEL_VALUE_ALLOW = Object.freeze({
  source: SOURCES,
  action: ACTIONS,
  status: STATUSES,
  mode: MODES,
  result_class: RESULT_CLASSES,
  model: Object.freeze(['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'o4-mini']),
})

export const OTHER_LABEL = 'other'
export const OVERFLOW_LABEL = '__overflow__'
export const DEFAULT_MAX_SERIES_PER_METRIC = 256
export const DEFAULT_MAX_LABEL_CHARS = 64
export const DEFAULT_TRACE_ATTRIBUTE_KEYS = Object.freeze([
  'source',
  'action',
  'status',
  'reason',
  'mode',
  'resource',
  'result_class',
  'model',
  'repo',
  'site',
  'http_status',
  'queue_depth',
  'ratelimit_remaining',
  'duration_ms',
])

export const DEFAULT_LATENCY_BUCKETS_MS = Object.freeze([
  5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000,
])

export const DEFAULT_SLO = Object.freeze({
  availabilityTarget: 0.99,
  latencyMs: 1000,
  windowMs: 3_600_000,
  longWindowMs: 86_400_000,
})

export const METRIC_NAMES = Object.freeze({
  callsTotal: 'nx_bridge_calls_total',
  callDurationMs: 'nx_bridge_call_duration_ms',
  mockTotal: 'nx_bridge_mock_total',
  deniedTotal: 'nx_bridge_denied_total',
  failClosedTotal: 'nx_bridge_fail_closed_total',
  http403Total: 'nx_bridge_http_403_total',
  ratelimitRemaining: 'nx_bridge_ratelimit_remaining',
  ratelimitLimit: 'nx_bridge_ratelimit_limit',
  queueDepth: 'nx_bridge_queue_depth',
  cardinalityOverflowTotal: 'nx_bridge_cardinality_overflow_total',
  exportDeniedTotal: 'nx_bridge_export_denied_total',
  sanitizerHitsTotal: 'nx_bridge_sanitizer_hits_total',
  spansTotal: 'nx_bridge_spans_total',
  spanDurationMs: 'nx_bridge_span_duration_ms',
  errorsTotal: 'nx_bridge_errors_total',
})

export const METRIC_HELP = Object.freeze({
  [METRIC_NAMES.callsTotal]: 'Integration call count by source, action, status, and reason.',
  [METRIC_NAMES.callDurationMs]: 'Integration call latency in milliseconds.',
  [METRIC_NAMES.mockTotal]: 'Calls served by the deterministic mock.',
  [METRIC_NAMES.deniedTotal]: 'Calls denied as a side effect or live path.',
  [METRIC_NAMES.failClosedTotal]: 'Calls that failed closed.',
  [METRIC_NAMES.http403Total]: 'HTTP 403 responses observed from an injected transport.',
  [METRIC_NAMES.ratelimitRemaining]: 'Last observed rate-limit remaining tokens (gauge).',
  [METRIC_NAMES.ratelimitLimit]: 'Last observed rate-limit ceiling (gauge).',
  [METRIC_NAMES.queueDepth]: 'Observed integration queue depth (gauge).',
  [METRIC_NAMES.cardinalityOverflowTotal]: 'Series dropped or collapsed by the cardinality guard.',
  [METRIC_NAMES.exportDeniedTotal]: 'Attempts to use a live / network exporter, always denied.',
  [METRIC_NAMES.sanitizerHitsTotal]: 'Export-time secret-shape hits that were scrubbed.',
  [METRIC_NAMES.spansTotal]: 'Finished spans by source and status.',
  [METRIC_NAMES.spanDurationMs]: 'Finished span duration in milliseconds.',
  [METRIC_NAMES.errorsTotal]: 'Classified integration errors by taxonomy class.',
})

export const RESOURCE_CATALOG = Object.freeze({
  'antonioportfelli-boop/FRAME.9': 'frame9',
  'antonioportfelli-boop/KRATT-PRIME': 'kratt_prime_fork',
  '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-': 'steel',
  '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-AURA-ULTIMA': 'aura_ultima',
  '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK': 'apex',
  '1082c1a5-9e71-43ca-a70d-cf4c1c30c942': 'kratt_fabric',
  '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5': 'architect_3xtrinity',
  'f07f0144-9ba2-40b2-a151-840932c4142f': 'apex_offer_desk',
  kratt_fabric: 'kratt_fabric',
  'architect-3xtrinity': 'architect_3xtrinity',
  'apex-offer-desk': 'apex_offer_desk',
})

export const FORBIDDEN_ATTRIBUTE_KEYS = Object.freeze([
  'authorization',
  'cookie',
  'set-cookie',
  'token',
  'access_token',
  'refresh_token',
  'id_token',
  'api_key',
  'apikey',
  'api-key',
  'x-api-key',
  'x-netlify-token',
  'x-github-token',
  'openai-api-key',
  'password',
  'secret',
  'webhook_secret',
  'private_key',
  'client_secret',
])

export function isSource(v) {
  return SOURCES.includes(v)
}

export function isAction(v) {
  return ACTIONS.includes(v)
}

export function isStatus(v) {
  return STATUSES.includes(v)
}

export function isMode(v) {
  return MODES.includes(v)
}

export function metricHelp(name) {
  return METRIC_HELP[name] ?? `nx-bridge telemetry series ${name}`
}
