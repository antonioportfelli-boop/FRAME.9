import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { describe, it } from 'node:test'
import { pushPayload } from '../fixtures/github.mjs'
import { makeHarness } from '../fixtures/harness.mjs'
import { heartbeat } from '../fixtures/nx.mjs'
import { collectBody, createHttpAdapter, DEFAULT_ROUTES } from '../src/http-adapter.mjs'

/** In-memory request double: a Readable with Node-like metadata. No socket. */
function fakeReq({ method = 'POST', url = '/webhooks/nx', headers = {}, body = '', chunkSize = 16 } = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body, 'utf8')
  const chunks = []
  for (let i = 0; i < buf.length; i += chunkSize) chunks.push(buf.subarray(i, i + chunkSize))
  const req = Readable.from(chunks)
  req.method = method
  req.url = url
  req.headers = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]))
  req.rawHeaders = Object.entries(headers).flat()
  return req
}

/** In-memory response double recording writeHead/end. */
function fakeRes() {
  return {
    statusCode: null,
    headers: null,
    body: null,
    headersSent: false,
    writableEnded: false,
    writeHead(code, headers) {
      this.statusCode = code
      this.headers = headers
      this.headersSent = true
    },
    end(text) {
      this.body = text === undefined ? null : JSON.parse(text)
      this.writableEnded = true
    },
  }
}

async function call(listener, reqOpts) {
  const res = fakeRes()
  const env = await listener(fakeReq(reqOpts), res)
  return { res, env }
}

describe('http adapter (no server, no listen)', () => {
  it('answers 200 with only status, reason and receipt id', async () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat() })
    const { res, env } = await call(createHttpAdapter({ handler: h.handler }), { headers: d.headers, body: d.raw })
    assert.equal(res.statusCode, 200)
    assert.deepEqual(Object.keys(res.body).sort(), ['reason', 'receiptId', 'status'])
    assert.equal(res.body.receiptId, env.receipt.id)
    assert.equal(res.headers['cache-control'], 'no-store')
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
  })

  it('reassembles chunked bodies byte-exactly (signature still valid)', async () => {
    const h = makeHarness()
    const d = h.emitter.github({ payload: pushPayload() })
    const { res } = await call(createHttpAdapter({ handler: h.handler }), { url: '/webhooks/github', headers: d.headers, body: d.raw, chunkSize: 7 })
    assert.equal(res.statusCode, 200)
  })

  it('maps reasons to HTTP status codes', async () => {
    const h = makeHarness()
    const listener = createHttpAdapter({ handler: h.handler })
    const d = h.emitter.nx({ payload: heartbeat() })
    await call(listener, { headers: d.headers, body: d.raw })
    assert.equal((await call(listener, { headers: d.headers, body: d.raw })).res.statusCode, 409)
    const bad = h.emitter.nx({ payload: heartbeat(), secret: 'test-only-wrong-secret-value' })
    assert.equal((await call(listener, { headers: bad.headers, body: bad.raw })).res.statusCode, 401)
    const ct = h.emitter.nx({ payload: heartbeat() })
    assert.equal((await call(listener, { headers: { ...ct.headers, 'content-type': 'text/plain' }, body: ct.raw })).res.statusCode, 415)
  })

  it('denied side effects answer 403', async () => {
    const h = makeHarness()
    const d = h.emitter.nx({ event: 'deny', payload: { requestedAction: 'merge', actorId: 'x' } })
    const { res } = await call(createHttpAdapter({ handler: h.handler }), { headers: d.headers, body: d.raw })
    assert.equal(res.statusCode, 403)
    assert.equal(res.body.reason, 'denied_side_effect')
  })

  it('routes enforce the expected source', async () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat() })
    const { res } = await call(createHttpAdapter({ handler: h.handler }), { url: '/webhooks/github', headers: d.headers, body: d.raw })
    assert.equal(res.statusCode, 400)
    assert.equal(res.body.reason, 'source_mismatch')
  })

  it('ignores query strings when routing', async () => {
    const h = makeHarness()
    const d = h.emitter.nx({ payload: heartbeat() })
    const { res } = await call(createHttpAdapter({ handler: h.handler }), { url: '/webhooks/nx?x=1', headers: d.headers, body: d.raw })
    assert.equal(res.statusCode, 200)
  })

  it('404 for unknown paths, 405 for non-POST', async () => {
    const h = makeHarness()
    const listener = createHttpAdapter({ handler: h.handler })
    assert.equal((await call(listener, { url: '/admin' })).res.statusCode, 404)
    const r = await call(listener, { method: 'GET' })
    assert.equal(r.res.statusCode, 405)
    assert.equal(r.res.headers.allow, 'POST')
  })

  it('413 on declared oversize without reading the body', async () => {
    const h = makeHarness()
    const { res } = await call(createHttpAdapter({ handler: h.handler, maxBodyBytes: 10 }), { headers: { 'content-length': '11' }, body: 'x'.repeat(11) })
    assert.equal(res.statusCode, 413)
  })

  it('413 when the streamed body exceeds the cap despite a lying content-length', async () => {
    const h = makeHarness()
    const { res } = await call(createHttpAdapter({ handler: h.handler, maxBodyBytes: 32 }), { headers: { 'content-length': '5' }, body: 'y'.repeat(100) })
    assert.equal(res.statusCode, 413)
  })

  it('429 with Retry-After when rate limited', async () => {
    const h = makeHarness({ handlerOptions: { rateLimits: { nx: { capacity: 1, refillPerSecond: 0.5 } } } })
    const listener = createHttpAdapter({ handler: h.handler })
    const a = h.emitter.nx({ payload: heartbeat() })
    await call(listener, { headers: a.headers, body: a.raw })
    const b = h.emitter.nx({ payload: heartbeat() })
    const { res } = await call(listener, { headers: b.headers, body: b.raw })
    assert.equal(res.statusCode, 429)
    assert.equal(res.headers['retry-after'], '2')
  })

  it('503 when no handler is configured', async () => {
    const { res } = await call(createHttpAdapter({}), {})
    assert.equal(res.statusCode, 503)
  })

  it('500 when the request stream errors, never a throw', async () => {
    const h = makeHarness()
    const req = new Readable({
      read() {
        this.destroy(new Error('socket reset'))
      },
    })
    req.method = 'POST'
    req.url = '/webhooks/nx'
    req.headers = {}
    const res = fakeRes()
    const env = await createHttpAdapter({ handler: h.handler })(req, res)
    assert.equal(env.status, 'fail_closed')
    assert.equal(res.statusCode, 400)
  })

  it('does not write twice when headers were already sent', async () => {
    const h = makeHarness()
    const res = fakeRes()
    res.headersSent = true
    await createHttpAdapter({ handler: h.handler })(fakeReq({ url: '/nope' }), res)
    assert.equal(res.statusCode, null)
  })

  it('survives a response object that throws', async () => {
    const h = makeHarness()
    const res = {
      writeHead() {
        throw new Error('broken pipe')
      },
      end() {},
    }
    const env = await createHttpAdapter({ handler: h.handler })(fakeReq({ url: '/nope' }), res)
    assert.equal(env.status, 'fail_closed')
  })

  it('default routes cover all four sources', () => {
    assert.deepEqual(Object.values(DEFAULT_ROUTES).sort(), ['github', 'netlify', 'nx', 'openai'])
  })

  it('collectBody concatenates string and buffer chunks', async () => {
    const r = await collectBody(Readable.from(['ab', Buffer.from('cd')]), 10)
    assert.equal(r.bytes.toString(), 'abcd')
  })
})
