/**
 * Built-in workflow (saga) definitions.
 *
 *   pr_opened_summary       github.pull_request opened/reopened/synchronize/ready_for_review
 *                           side_effect_gate -> catalog_lookup -> check_pr_base -> fetch_pull
 *                           -> fetch_files? -> mock_summary? ; finally audit_receipt
 *   pr_closed_record        github.pull_request closed (merge is observed, never performed)
 *   push_catalog_sync       github.push
 *   workflow_run_triage     github.workflow_run
 *   deploy_preview_meta     netlify.deploy_preview (metadata only)
 *   production_deploy_denied netlify.deploy (the deploy step is always denied)
 *   completion_audit        openai.completion (mock-only; live sources denied)
 *   deny_notice             nx.deny
 *   heartbeat               nx.heartbeat
 *
 * "?" marks optional steps: a failure or denial there does not fail the saga.
 * All GitHub/Netlify access goes through ctx.clients (injected transports).
 * The ChatGPT summary is always the deterministic mock.
 */
import { GITHUB_READ_PATHS } from '../_common/github-client.mjs'
import { stepFail, stepOk, stepReject } from './saga.mjs'

const MAX_FILES_IN_SUMMARY = 20

function splitRepo(fullName) {
  if (typeof fullName !== 'string') return null
  const i = fullName.indexOf('/')
  if (i <= 0 || i === fullName.length - 1) return null
  return { owner: fullName.slice(0, i), name: fullName.slice(i + 1) }
}

function branchOfRef(ref) {
  if (typeof ref !== 'string') return null
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : null
}

/** Convert a client envelope (from _common) into a step result. */
function fromEnvelope(res, mapOutput) {
  if (!res || typeof res !== 'object') return stepFail('internal_error')
  if (res.status !== 'ok') return { status: res.status, reason: res.reason ?? 'internal_error', output: null }
  try {
    return stepOk(mapOutput ? mapOutput(res.output) : res.output, res.reason === 'mock' ? 'mock' : 'ok')
  } catch {
    return stepFail('malformed_input')
  }
}

// ---------------------------------------------------------------- shared steps

export function sideEffectGateStep() {
  return {
    name: 'side_effect_gate',
    capability: 'trace.record',
    cost: 1,
    when: (ctx) => ctx.event.requestedSideEffects.length > 0,
    run(ctx) {
      const decisions = ctx.event.requestedSideEffects.map((effect) => {
        const d = ctx.policy.decideSideEffect(effect, ctx.event.humanApproved === true)
        return { effect, allowed: d.allowed, reason: d.reason, detail: d.detail, capability: d.capability }
      })
      ctx.recordAudit('deny', {
        eventId: ctx.event.id,
        type: ctx.event.type,
        requested: ctx.event.requestedSideEffects,
        humanApproved: ctx.event.humanApproved === true,
        decisions,
      })
      if (decisions.every((d) => d.allowed)) return stepOk({ decisions })
      return { status: 'deny', reason: 'denied_side_effect', output: { decisions } }
    },
  }
}

export function catalogRepoStep() {
  return {
    name: 'catalog_lookup',
    capability: 'catalog.read',
    cost: 1,
    run(ctx) {
      const repo = ctx.catalog.lookupRepo(ctx.event.repo)
      if (!repo) return stepReject('catalog_miss', { repo: ctx.event.repo ?? null })
      return stepOk({ fullName: repo.fullName, owner: repo.owner, name: repo.name, workBranch: repo.workBranch, defaultBranch: repo.defaultBranch, targetable: repo.targetable })
    },
  }
}

export function siteLookupStep() {
  return {
    name: 'site_lookup',
    capability: 'catalog.read',
    cost: 1,
    run(ctx) {
      const site = ctx.catalog.lookupSite(ctx.event.siteId)
      if (!site) return stepReject('catalog_miss', { siteId: ctx.event.siteId ?? null })
      return stepOk({ siteId: site.siteId, name: site.name, sso: site.sso === true, primaryUrl: site.primaryUrl })
    },
  }
}

function auditKindFor(ctx, fallback) {
  const s = ctx.saga?.status
  if (s === 'denied') return 'deny'
  if (s === 'failed' || s === 'compensated') return 'error'
  return fallback
}

export function auditReceiptStep(kind = 'webhook') {
  return {
    name: 'audit_receipt',
    capability: 'audit.append',
    cost: 1,
    run(ctx) {
      const entry = ctx.recordAudit(auditKindFor(ctx, kind), {
        eventId: ctx.event.id,
        type: ctx.event.type,
        repo: ctx.event.repo,
        siteId: ctx.event.siteId,
        workflow: ctx.workflow,
        sagaStatus: ctx.saga?.status ?? null,
        reason: ctx.saga?.reason ?? null,
        failedStep: ctx.saga?.failedStep ?? null,
        stepsDone: Object.keys(ctx.results).sort(),
      })
      if (!entry) return stepFail('internal_error')
      return stepOk({ seq: entry.seq, digest: entry.digest })
    },
  }
}

export function mockSummaryStep({ when, buildMessages, model = 'gpt-4o-mini' }) {
  return {
    name: 'mock_summary',
    capability: 'openai.complete_mock',
    optional: true,
    cost: 4,
    when,
    async run(ctx) {
      const messages = buildMessages(ctx)
      const res = await ctx.clients.openai.complete({ requestId: ctx.event.requestId || ctx.event.id, model, messages, seed: ctx.seed, budget: { maxTokens: 256 } })
      if (res.status !== 'ok') return { status: res.status, reason: res.reason, output: null }
      if (res.reason !== 'mock' || res.output?.source !== 'mock') return stepFail('mock_source_mismatch')
      ctx.recordAudit('mock', { eventId: ctx.event.id, model: res.output.model, digest: res.output.digest })
      return stepOk({ source: 'mock', model: res.output.model, text: res.output.text, digest: res.output.digest }, 'mock')
    },
    compensate(ctx) {
      // The summary is advisory; on saga failure it is retracted so no stale text is published to the board.
      ctx.results.mock_summary = null
    },
  }
}

function githubRead(name, { optional = false, path, map, when, cost = 2 }) {
  return {
    name,
    capability: 'github.read',
    optional,
    cost,
    when,
    async run(ctx) {
      const repo = splitRepo(ctx.event.repo)
      if (!repo) return stepReject('malformed_input')
      const p = path(ctx, repo)
      if (typeof p !== 'string') return stepReject('malformed_input')
      const res = await ctx.clients.github.request('GET', p, { requestId: ctx.event.requestId || ctx.event.id })
      ctx.recordAudit('client_call', { client: 'github', method: 'GET', path: p, status: res.status, reason: res.reason })
      return fromEnvelope(res, (out) => map(out?.body ?? null, ctx))
    },
  }
}

// ---------------------------------------------------------------- workflows

export function prOpenedSummary() {
  return {
    name: 'pr_opened_summary',
    version: 1,
    description: 'PR opened -> catalog lookup -> pull metadata -> optional mock ChatGPT summary -> audit receipt',
    steps: [
      sideEffectGateStep(),
      catalogRepoStep(),
      {
        name: 'check_pr_base',
        capability: 'catalog.read',
        run(ctx) {
          const base = ctx.event.attrs.baseRef
          if (!base || !ctx.event.attrs.prNumber) return stepReject('malformed_input', { base: base ?? null })
          return stepOk({ base, allowed: ctx.catalog.isAllowedPrBase(ctx.event.repo, base), expected: ctx.results.catalog_lookup.workBranch })
        },
      },
      githubRead('fetch_pull', {
        path: (ctx, r) => GITHUB_READ_PATHS.pull(r.owner, r.name, ctx.event.attrs.prNumber),
        map: (b) => ({
          number: Number(b?.number ?? 0),
          title: typeof b?.title === 'string' ? b.title.slice(0, 300) : null,
          state: b?.state ?? null,
          draft: b?.draft === true,
          headSha: b?.head?.sha ?? null,
          baseRef: b?.base?.ref ?? null,
          additions: Number(b?.additions ?? 0),
          deletions: Number(b?.deletions ?? 0),
          changedFiles: Number(b?.changed_files ?? 0),
        }),
      }),
      githubRead('fetch_files', {
        optional: true,
        path: (ctx, r) => `${GITHUB_READ_PATHS.pull(r.owner, r.name, ctx.event.attrs.prNumber)}/files`,
        map: (b) => {
          const files = Array.isArray(b) ? b : []
          return { count: files.length, paths: files.slice(0, MAX_FILES_IN_SUMMARY).map((f) => String(f?.filename ?? '')) }
        },
      }),
      mockSummaryStep({
        when: (ctx) => ctx.results.fetch_pull && ctx.results.fetch_pull.draft !== true,
        buildMessages: (ctx) => {
          const pr = ctx.results.fetch_pull
          const files = ctx.results.fetch_files?.paths ?? []
          return [
            { role: 'system', content: 'Summarise this pull request in two sentences. Do not recommend merging.' },
            { role: 'user', content: `Repo ${ctx.event.repo} PR #${pr.number}: ${pr.title ?? '(untitled)'} into ${pr.baseRef ?? '?'}; +${pr.additions}/-${pr.deletions} in ${pr.changedFiles} files.${files.length ? ` Files: ${files.join(', ')}` : ''}` },
          ]
        },
      }),
    ],
    finally: [auditReceiptStep('webhook')],
  }
}

export function prClosedRecord() {
  return {
    name: 'pr_closed_record',
    version: 1,
    description: 'PR closed: record whether GitHub reports it merged. The orchestrator never merges.',
    steps: [
      sideEffectGateStep(),
      catalogRepoStep(),
      {
        name: 'record_close',
        capability: 'catalog.read',
        run(ctx) {
          const a = ctx.event.attrs
          if (!a.prNumber) return stepReject('malformed_input')
          return stepOk({ prNumber: a.prNumber, mergedUpstream: a.merged === true, mergedByOrchestrator: false, baseRef: a.baseRef })
        },
      },
    ],
    finally: [auditReceiptStep('webhook')],
  }
}

export function pushCatalogSync() {
  return {
    name: 'push_catalog_sync',
    version: 1,
    description: 'Push observed -> classify ref -> read branch head -> audit receipt',
    steps: [
      sideEffectGateStep(),
      catalogRepoStep(),
      {
        name: 'classify_ref',
        capability: 'catalog.read',
        run(ctx) {
          const branch = branchOfRef(ctx.event.ref)
          if (!branch) return stepOk({ branch: null, kind: 'non_branch_ref', flags: [] })
          const repo = ctx.results.catalog_lookup
          const flags = []
          if (branch === repo.defaultBranch && repo.workBranch !== repo.defaultBranch) flags.push('default_branch_push_observed')
          if (ctx.event.attrs.forced) flags.push('force_push_observed')
          return stepOk({ branch, kind: branch === repo.workBranch ? 'work_branch' : branch === repo.defaultBranch ? 'default_branch' : 'feature_branch', flags })
        },
      },
      githubRead('fetch_branch', {
        when: (ctx) => Boolean(ctx.results.classify_ref?.branch),
        path: (ctx, r) => GITHUB_READ_PATHS.branch(r.owner, r.name, ctx.results.classify_ref.branch),
        map: (b, ctx) => {
          const sha = b?.commit?.sha ?? null
          return { sha, matchesPush: Boolean(sha && ctx.event.attrs.after && sha === ctx.event.attrs.after), protected: b?.protected === true }
        },
      }),
    ],
    finally: [auditReceiptStep('webhook')],
  }
}

export function classifyConclusion(status, conclusion) {
  if (status && status !== 'completed') return 'pending'
  if (conclusion === 'success') return 'green'
  if (conclusion === 'skipped' || conclusion === 'neutral') return 'neutral'
  if (conclusion === 'cancelled') return 'cancelled'
  if (conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'startup_failure' || conclusion === 'action_required') return 'red'
  return 'unknown'
}

export function workflowRunTriage() {
  return {
    name: 'workflow_run_triage',
    version: 1,
    description: 'CI run observed -> read run metadata -> classify -> optional mock summary for red runs -> audit',
    steps: [
      sideEffectGateStep(),
      catalogRepoStep(),
      githubRead('fetch_run', {
        when: (ctx) => Boolean(ctx.event.attrs.runId),
        path: (ctx, r) => `${GITHUB_READ_PATHS.actionsRuns(r.owner, r.name)}/${ctx.event.attrs.runId}`,
        map: (b) => ({ id: Number(b?.id ?? 0), name: b?.name ?? null, status: b?.status ?? null, conclusion: b?.conclusion ?? null, headBranch: b?.head_branch ?? null, htmlUrl: b?.html_url ?? null }),
      }),
      {
        name: 'classify_run',
        capability: 'catalog.read',
        run(ctx) {
          const fetched = ctx.results.fetch_run
          const status = fetched?.status ?? ctx.event.attrs.runStatus
          const conclusion = fetched?.conclusion ?? ctx.event.attrs.conclusion
          const verdict = classifyConclusion(status, conclusion)
          const branch = fetched?.headBranch ?? ctx.event.attrs.headBranch
          return stepOk({ verdict, status: status ?? null, conclusion: conclusion ?? null, branch: branch ?? null, onWorkBranch: branch === ctx.results.catalog_lookup.workBranch })
        },
      },
      mockSummaryStep({
        when: (ctx) => ctx.results.classify_run?.verdict === 'red',
        buildMessages: (ctx) => [
          { role: 'system', content: 'Explain a red CI run in one sentence. Do not propose re-running or merging.' },
          { role: 'user', content: `Repo ${ctx.event.repo} run ${ctx.results.fetch_run?.name ?? ctx.event.attrs.runName ?? '?'} on ${ctx.results.classify_run.branch ?? '?'} concluded ${ctx.results.classify_run.conclusion ?? '?'}.` },
        ],
      }),
    ],
    finally: [auditReceiptStep('webhook')],
  }
}

export function deployPreviewMeta() {
  return {
    name: 'deploy_preview_meta',
    version: 1,
    description: 'Netlify deploy-preview observed -> site lookup -> deploy metadata (read only) -> link repo -> audit',
    steps: [
      sideEffectGateStep(),
      siteLookupStep(),
      {
        name: 'fetch_deploy',
        capability: 'netlify.preview_meta',
        cost: 2,
        async run(ctx) {
          if (!ctx.event.deployId) return stepReject('malformed_input')
          const res = await ctx.clients.netlify.getDeployForSite(ctx.event.siteId, ctx.event.deployId, { requestId: ctx.event.requestId || ctx.event.id })
          ctx.recordAudit('client_call', { client: 'netlify', operation: 'get-deploy-for-site', siteId: ctx.event.siteId, deployId: ctx.event.deployId, status: res.status, reason: res.reason })
          return fromEnvelope(res, (b) => ({
            deployId: b?.id ?? ctx.event.deployId,
            state: b?.state ?? null,
            context: b?.context ?? ctx.event.attrs.context ?? null,
            previewUrl: b?.deploy_ssl_url ?? b?.deploy_url ?? ctx.event.previewUrl ?? null,
            commitRef: b?.commit_ref ?? ctx.event.attrs.commitRef ?? null,
            branch: b?.branch ?? ctx.event.attrs.branch ?? null,
            publishedAt: b?.published_at ?? null,
          }))
        },
      },
      {
        name: 'link_repo',
        capability: 'catalog.read',
        run(ctx) {
          const repos = ctx.catalog.reposForSite(ctx.event.siteId).map((r) => r.fullName)
          return stepOk({ repos, commitRef: ctx.results.fetch_deploy?.commitRef ?? null, ssoProtected: ctx.results.site_lookup.sso })
        },
      },
    ],
    finally: [auditReceiptStep('webhook')],
  }
}

export function productionDeployDenied() {
  return {
    name: 'production_deploy_denied',
    version: 1,
    description: 'netlify.deploy (production) -> site lookup -> deploy step denied by policy -> audit deny',
    steps: [
      sideEffectGateStep(),
      siteLookupStep(),
      {
        name: 'request_deploy',
        capability: 'netlify.deploy',
        async run(ctx) {
          // Unreachable under the policy table; kept so a weakened table still hits the client's own deny.
          const res = await ctx.clients.netlify.createDeploy({ requestId: ctx.event.requestId })
          return { status: res.status, reason: res.reason, output: null }
        },
      },
    ],
    finally: [auditReceiptStep('deny')],
  }
}

export function completionAudit() {
  return {
    name: 'completion_audit',
    version: 1,
    description: 'openai.completion receipt -> model check -> mock-source verification (live denied) -> audit',
    steps: [
      sideEffectGateStep(),
      {
        name: 'model_check',
        capability: 'catalog.read',
        run(ctx) {
          const model = ctx.event.attrs.model
          if (!model || !ctx.catalog.hasModel(model)) return stepReject('catalog_miss', { model: model ?? null })
          return stepOk({ model })
        },
      },
      {
        name: 'verify_mock_source',
        capability: 'trace.record',
        when: (ctx) => ctx.event.attrs.completionSource === 'mock',
        run: (ctx) => stepOk({ source: 'mock', promptDigest: ctx.event.attrs.promptDigest ?? null }),
      },
      {
        name: 'live_source_guard',
        capability: 'openai.complete_live',
        when: (ctx) => ctx.event.attrs.completionSource !== 'mock',
        run: () => stepFail('denied_side_effect'),
      },
    ],
    finally: [auditReceiptStep('mock')],
  }
}

export function denyNotice() {
  return {
    name: 'deny_notice',
    version: 1,
    description: 'nx.deny -> evaluate each requested effect against the policy -> append deny entry',
    steps: [
      {
        name: 'record_deny',
        capability: 'audit.append',
        run(ctx) {
          const decisions = ctx.event.requestedSideEffects.map((effect) => {
            const d = ctx.policy.decideSideEffect(effect, ctx.event.humanApproved === true)
            return { effect, allowed: d.allowed, reason: d.reason, detail: d.detail }
          })
          const entry = ctx.recordAudit('deny', { eventId: ctx.event.id, requested: ctx.event.requestedSideEffects, decisions })
          return stepOk({ seq: entry?.seq ?? null, denied: decisions.filter((d) => !d.allowed).length, decisions })
        },
      },
    ],
  }
}

export function heartbeat() {
  return {
    name: 'heartbeat',
    version: 1,
    description: 'nx.heartbeat -> health probe (queues, budget, DLQ) recorded in the trace',
    steps: [
      {
        name: 'health_probe',
        capability: 'trace.record',
        run(ctx) {
          const h = typeof ctx.health === 'function' ? ctx.health() : null
          if (!h) return stepFail('internal_error')
          return stepOk(h)
        },
      },
    ],
  }
}

export function createBuiltinWorkflows() {
  return [
    prOpenedSummary(),
    prClosedRecord(),
    pushCatalogSync(),
    workflowRunTriage(),
    deployPreviewMeta(),
    productionDeployDenied(),
    completionAudit(),
    denyNotice(),
    heartbeat(),
  ]
}
