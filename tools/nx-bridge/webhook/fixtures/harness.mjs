/**
 * Test harness: a handler, an emitter and a manual clock wired to the same
 * synthetic secrets. Secrets are derived in-process from fixed labels and are
 * prefixed `test-only-`; they are not credentials for any system.
 */
import { manualClock } from '../src/clock.mjs'
import { createWebhookHandler } from '../src/handler.mjs'
import { createMockEmitter, syntheticSecret, syntheticWhsec } from '../src/mock-emitter.mjs'

export const T0 = Date.parse('2026-11-29T04:30:00.000Z')

export function testSecrets(label = 'default') {
  return {
    github: syntheticSecret(`${label}:github`),
    netlify: syntheticSecret(`${label}:netlify`),
    openai: syntheticWhsec(`${label}:openai`),
    nx: syntheticSecret(`${label}:nx`),
  }
}

export function makeHarness({ start = T0, seed = 'harness', label = 'default', handlerOptions = {}, emitterSecrets } = {}) {
  const clock = manualClock(start)
  const secrets = testSecrets(label)
  const receiptSecret = syntheticSecret(`${label}:receipt`)
  const auditSink = makeMemorySink()
  const handler = createWebhookHandler({ secrets, receiptSecret, clock, seed, auditSink, ...handlerOptions })
  const emitter = createMockEmitter({ secrets: emitterSecrets ?? secrets, clock, seed: `${seed}:emitter` })
  return { clock, secrets, receiptSecret, handler, emitter, auditSink }
}

export function makeMemorySink() {
  const entries = []
  return {
    entries,
    append(entry) {
      entries.push(entry)
    },
    list() {
      return entries.slice()
    },
  }
}
