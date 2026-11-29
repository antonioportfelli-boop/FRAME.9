/**
 * ChatGPT / OpenAI-compatible adapter (nx-integration/v1).
 *
 * Default route is the deterministic seeded mock. `mode: 'transport'` uses an
 * injected transport (tests only). `mode: 'live'` is always denied this wave.
 * Every public method returns a frozen envelope and never throws.
 */
import { canonicalize, failClosed, NX_API_VERSION, ok, rejected, sha256Hex } from '../_common/integration-api.mjs'
import { createAuditLog } from '../_common/audit-log.mjs'
import { buildReceipt } from '../_common/webhook-receipt.mjs'
import { checkBudget, fitMessages } from './budget.mjs'
import { createConversationStore } from './conversation-store.mjs'
import { mockEmbeddings } from './embeddings.mjs'
import { checkChatRequest, checkSecrets, resolveLimits } from './hygiene.mjs'
import { mockChatCompletion } from './mock-engine.mjs'
import { getModel, hasCapability, listModelsPayload, MODEL_CATALOG, resolveModel } from './models.mjs'
import { deriveSeed } from './prng.mjs'
import { REASONS } from './reason-codes.mjs'
import { buildChatRequest, buildEmbeddingsRequest, buildModelsRequest, planDispatch } from './request-builder.mjs'
import { parseChatCompletion, parseEmbeddings, parseErrorBody, parseModelList } from './response-parser.mjs'
import { assembleChunks, buildChunks, parseSse, streamChunks, toSse } from './streaming.mjs'
import { createSessionGuard } from './session-guard.mjs'
import { resolveOpenaiToken } from './token-resolver.mjs'
import { estimatePromptTokens } from './tokenizer.mjs'
import { validateToolCall } from './tools.mjs'
import { callTransport } from './transport.mjs'
import { renderTranscript, TRANSCRIPT_FORMATS } from './transcript.mjs'
import { createUsageLedger } from './usage-ledger.mjs'

/** Side effects that exist as named methods so callers get a typed deny. */
export const DENIED_METHODS = Object.freeze(['liveComplete', 'send', 'enable', 'deploy', 'publish', 'fineTune', 'uploadFile', 'createAssistant', 'createBatch'])

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

export function createOpenaiAdapter(options = {}) {
  const opts = isObject(options) ? options : {}
  const baseSeed = typeof opts.seed === 'string' || typeof opts.seed === 'number' ? String(opts.seed) : ''
  const token = resolveOpenaiToken({ env: opts.env })
  const transport = opts.transport && typeof opts.transport.request === 'function' ? opts.transport : null
  const limits = resolveLimits(opts.limits)
  const strictModels = opts.strictModels === true
  const clock = typeof opts.clock === 'function' ? opts.clock : null
  const receiptSecret = typeof opts.receiptSecret === 'string' && opts.receiptSecret ? opts.receiptSecret : null
  const retry = isObject(opts.retry) ? opts.retry : undefined
  const sleep = typeof opts.sleep === 'function' ? opts.sleep : undefined
  const audit = createAuditLog({ sink: opts.auditSink })
  const ledger = createUsageLedger({ sink: opts.ledgerSink })
  const conversations = createConversationStore({ sink: opts.conversationSink, seed: baseSeed, messageLimits: limits, clock: clock ?? undefined, limits: opts.storeLimits })
  const guard = createSessionGuard({ ...(isObject(opts.sessionLimits) ? opts.sessionLimits : {}), now: clock ?? undefined })
  let callCounter = 0

  function nowMs() {
    return clock ? Number(clock()) || 0 : 0
  }

  function isoNow() {
    return new Date(nowMs()).toISOString()
  }

  function nextRequestId(seed) {
    callCounter += 1
    return `req_${deriveSeed(seed, `request:${callCounter}`).slice(0, 20)}`
  }

  function receiptFor({ type, action, status, requestId, seed, payload }) {
    const id = `nxr_${sha256Hex(canonicalize({ requestId, type, seed, n: callCounter })).slice(0, 32)}`
    return buildReceipt({
      id,
      ts: isoNow(),
      source: type.startsWith('nx.') ? 'nx' : 'openai',
      type,
      action,
      status,
      requestId,
      seed,
      payload,
      secret: receiptSecret ?? undefined,
      nonce: `nxn_${deriveSeed(id, 'nonce').slice(0, 24)}`,
    })
  }

  function log(kind, payload, requestId, seed) {
    audit.append({ ts: isoNow(), actor: 'nx-openai', kind, payload, requestId, seed })
  }

  function deny(reason, { requestId = '', seed = baseSeed, method = 'unknown', status = 'fail_closed' } = {}) {
    const receipt = receiptFor({ type: 'nx.deny', action: 'deny', status, requestId, seed, payload: { method, reason } })
    log('deny', { method, reason }, requestId, seed)
    const extra = { requestId, seed, receipt, action: 'deny' }
    return status === 'reject' ? rejected(reason, extra) : failClosed(reason, extra)
  }

  function contextOf(request, method) {
    const seed = request.seed !== undefined ? String(request.seed) : baseSeed
    const requestId = typeof request.requestId === 'string' && request.requestId ? request.requestId : nextRequestId(seed)
    return { seed, requestId, method, mode: request.mode ?? 'mock' }
  }

  /** Shared validation for chat-shaped requests. Returns { ok, ctx, model, deny }. */
  function prepareChat(request, method) {
    if (!isObject(request)) return { ok: false, deny: deny(REASONS.MALFORMED_INPUT, { method }) }
    const ctx = contextOf(request, method)
    const resolved = resolveModel(request.model, { kind: 'chat', strict: strictModels })
    if (!resolved.ok) return { ok: false, deny: deny(REASONS.UNKNOWN_MODEL, ctx) }
    const model = resolved.model
    const hygiene = checkChatRequest(request, limits)
    if (!hygiene.ok) return { ok: false, deny: deny(hygiene.reason, ctx) }
    if (Array.isArray(request.tools) && request.tools.length && !model.capabilities.includes('tools')) {
      return { ok: false, deny: deny(REASONS.MODEL_CAPABILITY, ctx) }
    }
    const budget = checkBudget({ model: model.id, messages: request.messages, tools: request.tools, budget: request.budget })
    if (!budget.ok) return { ok: false, deny: deny(budget.reason, ctx) }
    const plan = planDispatch({ mode: ctx.mode, transport })
    if (!plan.allowed) return { ok: false, deny: deny(plan.reason, ctx) }
    const admitted = guard.admit(budget.estimate.total)
    if (!admitted.ok) return { ok: false, deny: deny(admitted.reason, ctx) }
    return { ok: true, ctx, model, budget: budget.estimate, plan, fallback: resolved.fallback }
  }

  function chatResult({ ctx, completion, source, reason, model, fallback, tools }) {
    if (source === 'transport' && Array.isArray(tools)) {
      for (const ch of completion.choices) {
        for (const call of ch.message.tool_calls ?? []) {
          const v = validateToolCall(call, tools)
          if (!v.ok) return deny(v.reason, ctx)
        }
      }
    }
    const usage = completion.usage ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
    const entry = ledger.record({ requestId: ctx.requestId, kind: ctx.method, model: model.id, source, reason, usage })
    guard.consume(usage.total_tokens)
    const first = completion.choices[0]
    const output = {
      source,
      model: model.id,
      requestedModel: fallback ? null : model.id,
      modelFallback: fallback,
      id: completion.id,
      created: completion.created ?? 0,
      text: typeof first?.message?.content === 'string' ? first.message.content : null,
      toolCalls: first?.message?.tool_calls ?? [],
      finishReason: first?.finish_reason ?? null,
      choices: completion.choices,
      usage,
      language: completion.language ?? null,
      completionDigest: sha256Hex(canonicalize(completion.choices)),
    }
    const receipt = receiptFor({
      type: 'openai.completion',
      action: 'complete',
      status: 'ok',
      requestId: ctx.requestId,
      seed: ctx.seed,
      payload: { model: model.id, source, finishReason: output.finishReason, usage, ledgerSeq: entry.seq },
    })
    log(source === 'mock' ? 'mock' : 'client_call', { method: ctx.method, model: model.id, source, reason, usage, completionDigest: output.completionDigest }, ctx.requestId, ctx.seed)
    return ok('complete', output, { seed: ctx.seed, requestId: ctx.requestId, reason, receipt })
  }

  async function viaTransport(descriptor, ctx) {
    const res = await callTransport(transport, descriptor, { retry, sleep, now: nowMs })
    if (!res.ok) {
      const err = parseErrorBody(res.body)
      log('error', { method: ctx.method, status: res.status, reason: res.reason, attempts: res.attempts, retryAfterMs: res.retryAfterMs, errorType: err?.type ?? null }, ctx.requestId, ctx.seed)
    }
    return res
  }

  async function complete(request = {}) {
    try {
      const prep = prepareChat(request, 'chat.complete')
      if (!prep.ok) return prep.deny
      const { ctx, model, plan } = prep
      const maxTokens = request.budget?.maxTokens ?? 256
      if (plan.route === 'transport') {
        const descriptor = buildChatRequest({ ...request, model: model.id, requestId: ctx.requestId, stream: false }, { tokenPresent: token.present })
        const res = await viaTransport(descriptor, ctx)
        if (!res.ok) return deny(res.reason, ctx)
        const parsed = parseChatCompletion(res.body)
        if (!parsed.ok) return deny(parsed.reason, ctx)
        return chatResult({ ctx, completion: parsed.value, source: 'transport', reason: REASONS.OK, model, fallback: prep.fallback, tools: request.tools })
      }
      const completion = mockChatCompletion({
        seed: ctx.seed,
        model: model.id,
        messages: request.messages,
        tools: request.tools,
        toolChoice: request.tool_choice,
        maxTokens,
        n: request.n ?? 1,
        stop: request.stop,
        responseFormat: request.response_format,
        temperature: request.temperature,
        created: Math.floor(nowMs() / 1000),
      })
      return chatResult({ ctx, completion, source: 'mock', reason: REASONS.MOCK, model, fallback: prep.fallback })
    } catch {
      return failClosed(REASONS.MALFORMED_INPUT, { seed: baseSeed })
    }
  }

  /**
   * Streaming. Output carries `chunks` (OpenAI chunk objects) and `sse` text.
   * Use `iterate(envelope, { signal })` for an async iterator. Mock only; a
   * transport stream is assembled from SSE text returned by the transport.
   */
  async function stream(request = {}) {
    try {
      const prep = prepareChat(request, 'chat.stream')
      if (!prep.ok) return prep.deny
      const { ctx, model, plan } = prep
      if (!model.capabilities.includes('streaming')) return deny(REASONS.MODEL_CAPABILITY, ctx)
      let completion
      let source = 'mock'
      if (plan.route === 'transport') {
        const descriptor = buildChatRequest({ ...request, model: model.id, requestId: ctx.requestId, stream: true }, { tokenPresent: token.present })
        const res = await viaTransport(descriptor, ctx)
        if (!res.ok) return deny(res.reason, ctx)
        const parsed = parseSse(typeof res.body === 'string' ? res.body : '')
        const assembled = parsed.done ? assembleChunks(parsed.chunks) : null
        if (!assembled) return deny(REASONS.BAD_RESPONSE, ctx)
        completion = assembled
        source = 'transport'
      } else {
        completion = mockChatCompletion({
          seed: ctx.seed,
          model: model.id,
          messages: request.messages,
          tools: request.tools,
          toolChoice: request.tool_choice,
          maxTokens: request.budget?.maxTokens ?? 256,
          n: request.n ?? 1,
          stop: request.stop,
          responseFormat: request.response_format,
          temperature: request.temperature,
          created: Math.floor(nowMs() / 1000),
        })
      }
      const chunks = buildChunks(completion, { piece: request.chunkRuns ?? 3, includeUsage: true })
      const base = chatResult({ ctx, completion, source, reason: source === 'mock' ? REASONS.MOCK : REASONS.OK, model, fallback: prep.fallback, tools: request.tools })
      if (base.status !== 'ok') return base
      return ok('complete', { ...base.output, chunks, chunkCount: chunks.length, sse: toSse(chunks) }, { seed: ctx.seed, requestId: ctx.requestId, reason: base.reason, receipt: base.receipt })
    } catch {
      return failClosed(REASONS.MALFORMED_INPUT, { seed: baseSeed })
    }
  }

  function iterate(envelope, { signal } = {}) {
    const chunks = envelope?.status === 'ok' && Array.isArray(envelope.output?.chunks) ? envelope.output.chunks : []
    return streamChunks(chunks, { signal })
  }

  async function embed(request = {}) {
    try {
      if (!isObject(request)) return deny(REASONS.MALFORMED_INPUT, { method: 'embeddings.create' })
      const ctx = contextOf(request, 'embeddings.create')
      const resolved = resolveModel(request.model, { kind: 'embedding', strict: strictModels })
      if (!resolved.ok) return deny(REASONS.UNKNOWN_MODEL, ctx)
      const model = resolved.model
      const input = request.input
      const inputs = Array.isArray(input) ? input : [input]
      if (inputs.length === 0 || inputs.length > 2048 || inputs.some((s) => typeof s !== 'string' || s.length === 0)) return deny(REASONS.MALFORMED_INPUT, ctx)
      if (inputs.some((s) => s.length > limits.maxMessageChars)) return deny(REASONS.MESSAGE_TOO_LARGE, ctx)
      const dims = request.dimensions ?? model.dimensions
      if (!Number.isInteger(dims) || dims < 8 || dims > model.dimensions) return deny(REASONS.INVALID_PARAMETER, ctx)
      const secrets = checkSecrets(inputs, '$.input')
      if (!secrets.ok) return deny(secrets.reason, ctx)
      const plan = planDispatch({ mode: ctx.mode, transport })
      if (!plan.allowed) return deny(plan.reason, ctx)
      let payload
      let source = 'mock'
      if (plan.route === 'transport') {
        const descriptor = buildEmbeddingsRequest({ model: model.id, input: inputs, dimensions: request.dimensions, requestId: ctx.requestId }, { tokenPresent: token.present })
        const res = await viaTransport(descriptor, ctx)
        if (!res.ok) return deny(res.reason, ctx)
        const parsed = parseEmbeddings(res.body, { expectedCount: inputs.length })
        if (!parsed.ok) return deny(parsed.reason, ctx)
        payload = parsed.value
        source = 'transport'
      } else {
        payload = mockEmbeddings({ model: model.id, input: inputs, dimensions: dims, seed: ctx.seed })
      }
      const reason = source === 'mock' ? REASONS.MOCK : REASONS.OK
      const usage = { prompt_tokens: payload.usage?.prompt_tokens ?? 0, completion_tokens: 0, total_tokens: payload.usage?.total_tokens ?? 0 }
      ledger.record({ requestId: ctx.requestId, kind: 'embeddings', model: model.id, source, reason, usage })
      log(source === 'mock' ? 'mock' : 'client_call', { method: ctx.method, model: model.id, count: inputs.length, dims }, ctx.requestId, ctx.seed)
      return ok('complete', { source, model: model.id, dimensions: payload.data[0]?.embedding.length ?? 0, data: payload.data, usage }, { seed: ctx.seed, requestId: ctx.requestId, reason })
    } catch {
      return failClosed(REASONS.MALFORMED_INPUT, { seed: baseSeed })
    }
  }

  async function listModels(request = {}) {
    const req = isObject(request) ? request : {}
    const ctx = contextOf(req, 'models.list')
    const plan = planDispatch({ mode: ctx.mode, transport })
    if (!plan.allowed) return deny(plan.reason, ctx)
    if (plan.route === 'transport') {
      const res = await viaTransport(buildModelsRequest({ requestId: ctx.requestId }, { tokenPresent: token.present }), ctx)
      if (!res.ok) return deny(res.reason, ctx)
      const parsed = parseModelList(res.body)
      if (!parsed.ok) return deny(parsed.reason, ctx)
      return ok('read', { source: 'transport', ...parsed.value }, { seed: ctx.seed, requestId: ctx.requestId })
    }
    return ok('read', { source: 'catalog', ...listModelsPayload({ kind: req.kind }) }, { seed: ctx.seed, requestId: ctx.requestId, reason: REASONS.MOCK })
  }

  function getModelInfo(id) {
    const m = getModel(id)
    if (!m) return rejected(REASONS.UNKNOWN_MODEL, { action: 'read', seed: baseSeed })
    return ok('read', { source: 'catalog', model: m }, { seed: baseSeed })
  }

  function estimate(request = {}) {
    if (!isObject(request)) return failClosed(REASONS.MALFORMED_INPUT, { seed: baseSeed })
    const resolved = resolveModel(request.model, { kind: 'chat', strict: strictModels })
    if (!resolved.ok) return failClosed(REASONS.UNKNOWN_MODEL, { seed: baseSeed })
    const b = checkBudget({ model: resolved.model.id, messages: request.messages, tools: request.tools, budget: request.budget })
    const output = { model: resolved.model.id, prompt: estimatePromptTokens({ messages: request.messages, tools: request.tools }), withinBudget: b.ok, budgetReason: b.reason, estimate: b.estimate }
    return ok('read', output, { seed: baseSeed })
  }

  /** Preview of the HTTP request that a live call would make. Data only. */
  function previewRequest(kind, request = {}) {
    if (!isObject(request)) return failClosed(REASONS.MALFORMED_INPUT, { seed: baseSeed })
    const s = checkSecrets(request, '$')
    if (!s.ok) return failClosed(s.reason, { seed: baseSeed })
    let descriptor
    if (kind === 'chat') descriptor = buildChatRequest(request, { tokenPresent: token.present })
    else if (kind === 'embeddings') descriptor = buildEmbeddingsRequest(request, { tokenPresent: token.present })
    else if (kind === 'models') descriptor = buildModelsRequest(request, { tokenPresent: token.present })
    else return failClosed(REASONS.INVALID_PARAMETER, { seed: baseSeed })
    const plan = planDispatch({ mode: 'live', transport })
    return ok('preview_meta', { descriptor, liveDispatch: { allowed: plan.allowed, reason: plan.reason } }, { seed: baseSeed })
  }

  /* ---- conversations ---- */

  function wrapStore(r, action = 'read') {
    if (r.ok) return ok(action, r.value, { seed: baseSeed })
    if (r.reason === REASONS.SECRET_IN_PROMPT) return failClosed(r.reason, { seed: baseSeed })
    return rejected(r.reason, { action: 'deny', seed: baseSeed, output: r.detail ? { detail: r.detail } : null })
  }

  async function converse(conversationId, request = {}) {
    const conv = conversations.get(conversationId)
    if (!conv.ok) return wrapStore(conv)
    const req = isObject(request) ? request : {}
    const userMessages = Array.isArray(req.messages) ? req.messages : req.user !== undefined ? [{ role: 'user', content: req.user }] : []
    if (userMessages.length === 0) return failClosed(REASONS.EMPTY_MESSAGES, { seed: baseSeed })
    const preCheck = checkSecrets(userMessages, '$.messages')
    if (!preCheck.ok) return deny(preCheck.reason, { method: 'conversations.complete', seed: baseSeed })
    let history = [...conv.value.messages, ...userMessages]
    if (Number.isInteger(req.maxPromptTokens)) {
      history = fitMessages(history, req.maxPromptTokens, { tools: req.tools }).messages
    }
    const env = await complete({ ...req, messages: history })
    if (env.status !== 'ok') return env
    const assistant = env.output.choices[0].message
    const appended = conversations.append(conversationId, [...userMessages, assistant])
    if (!appended.ok) return wrapStore(appended)
    return ok('complete', { ...env.output, conversationId, revision: appended.value.revision }, { seed: env.repro.seed, requestId: '', reason: env.reason, receipt: env.receipt })
  }

  function transcript(conversationId, { format = 'text', maxChars } = {}) {
    if (!TRANSCRIPT_FORMATS.includes(format)) return failClosed(REASONS.INVALID_PARAMETER, { seed: baseSeed })
    const conv = conversations.get(conversationId)
    if (!conv.ok) return wrapStore(conv)
    return ok('read', { format, text: renderTranscript(conv.value.messages, { format, maxChars, title: conversationId }) }, { seed: baseSeed })
  }

  /* ---- side effects: always deny ---- */

  const denied = {}
  for (const name of DENIED_METHODS) {
    denied[name] = async (args = {}) => deny(REASONS.DENIED_SIDE_EFFECT, { method: name, requestId: isObject(args) && typeof args.requestId === 'string' ? args.requestId : '' })
  }

  return Object.freeze({
    apiVersion: NX_API_VERSION,
    operational: false,
    token: token.public,
    models: Object.freeze({ ids: Object.freeze(MODEL_CATALOG.map((m) => m.id)), list: listModels, get: getModelInfo, hasCapability }),
    chat: Object.freeze({ complete, stream, iterate }),
    complete,
    embeddings: Object.freeze({ create: embed }),
    tokens: Object.freeze({ estimate }),
    previewRequest,
    conversations: Object.freeze({
      create: (args) => wrapStore(conversations.create(isObject(args) ? args : {})),
      get: (id) => wrapStore(conversations.get(id)),
      append: (id, message) => wrapStore(conversations.append(id, message)),
      list: () => wrapStore(conversations.list()),
      fork: (id, args) => wrapStore(conversations.fork(id, isObject(args) ? args : {})),
      remove: (id) => wrapStore(conversations.remove(id)),
      complete: converse,
      transcript,
    }),
    ledger: Object.freeze({ totals: ledger.totals, entries: ledger.entries, verify: ledger.verify, remaining: ledger.remaining }),
    session: Object.freeze({ state: guard.state }),
    audit: Object.freeze({ list: audit.list, verifyChain: audit.verifyChain, length: audit.length }),
    ...denied,
  })
}
