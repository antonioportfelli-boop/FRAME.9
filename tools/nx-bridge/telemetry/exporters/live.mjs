/** Live / network exporters. Always deny this wave. No sockets, no OTLP, no HTTP. */
import { failClosed } from '../_common/integration-api.mjs'
import { METRIC_NAMES } from '../constants.mjs'

const DENY = 'denied_side_effect'

function deny(extra = {}) {
  return failClosed(DENY, { action: 'deny', reason: 'live_export_denied', ...extra })
}

export function exportLive(payload, extra = {}) {
  void payload
  return deny(extra)
}

export function exportOtlp(payload, extra = {}) {
  void payload
  return deny(extra)
}

export function exportHttp(payload, extra = {}) {
  void payload
  return deny(extra)
}

export function exportGrpc(payload, extra = {}) {
  void payload
  return deny(extra)
}

export function exportZipkin(payload, extra = {}) {
  void payload
  return deny(extra)
}

export function bindPrometheusPort(port, extra = {}) {
  void port
  return deny(extra)
}

export function createLiveExporter({ seed = '', registry } = {}) {
  function note() {
    if (registry && typeof registry.inc === 'function') {
      try {
        registry.inc(METRIC_NAMES.exportDeniedTotal, 1, { reason: 'live_export_denied' })
      } catch {
        // ignore
      }
    }
  }

  function wrap(fn) {
    return (payload, extra = {}) => {
      note()
      return fn(payload, { seed, ...extra })
    }
  }

  return Object.freeze({
    kind: 'live',
    operational: false,
    exportLive: wrap(exportLive),
    exportOtlp: wrap(exportOtlp),
    exportHttp: wrap(exportHttp),
    exportGrpc: wrap(exportGrpc),
    exportZipkin: wrap(exportZipkin),
    bindPrometheusPort: wrap(bindPrometheusPort),
    exportAll: wrap(exportLive),
  })
}
