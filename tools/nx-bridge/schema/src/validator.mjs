/**
 * Zero-dependency JSON Schema Draft 2020-12 validator (assertion subset).
 *
 * Implemented keywords
 *   core:        $schema $id $anchor $ref $defs $comment
 *   annotations: title description default examples deprecated readOnly writeOnly
 *   any:         type const enum
 *   object:      properties patternProperties additionalProperties required
 *                propertyNames minProperties maxProperties dependentRequired
 *                dependentSchemas
 *   string:      minLength maxLength pattern format
 *   number:      minimum maximum exclusiveMinimum exclusiveMaximum multipleOf
 *   array:       prefixItems items contains minContains maxContains minItems
 *                maxItems uniqueItems
 *   applicators: allOf anyOf oneOf not if then else
 *
 * Not implemented (rejected by the meta-checker so they cannot be silently
 * ignored): $dynamicRef, $dynamicAnchor, $vocabulary, unevaluatedProperties,
 * unevaluatedItems, contentEncoding, contentMediaType, contentSchema.
 *
 * `validate` never throws. Each error carries a machine `code` (see
 * error-codes.mjs), an RFC 6901 `instancePath`, and a `schemaPath` that names
 * the keyword location (`<base-uri>#<pointer>`).
 */
import { makeError } from './error-codes.mjs'
import { checkFormat } from './formats.mjs'
import { inspectInstance, normalizeLimits } from './hostile.mjs'
import { appendPointer, decodeFragment, resolvePointer } from './pointer.mjs'
import { firstDuplicate, jsonEqual, jsonTypeOf } from './equal.mjs'

export const DRAFT_2020_12 = 'https://json-schema.org/draft/2020-12/schema'
const ANON_BASE = 'nx://anonymous/'
const DEFAULT_STEP_BUDGET = 1_000_000
const MAX_BRANCH_DETAIL = 3

class BudgetFault {}
class SchemaFault {
  constructor(message, schemaPath) {
    this.message = message
    this.schemaPath = schemaPath
  }
}

/** Resolve a URI reference against a base. Returns null when unparseable. */
export function resolveUri(ref, base) {
  try {
    return new URL(ref, base).href
  } catch {
    return null
  }
}

function splitFragment(uri) {
  const i = uri.indexOf('#')
  return i === -1 ? [uri, ''] : [uri.slice(0, i), uri.slice(i + 1)]
}

/**
 * Index every schema resource reachable from `roots`: documents by `$id`,
 * embedded resources by nested `$id`, and `$anchor`s by `<base>#<name>`.
 * Returns `{ resources, anchors, baseOf }`.
 */
export function indexSchemas(roots) {
  const resources = new Map()
  const anchors = new Map()
  const baseOf = new WeakMap()
  const pointerOf = new WeakMap()
  let anon = 0
  for (const root of roots) {
    if (root === true || root === false) continue
    if (!root || typeof root !== 'object') continue
    const rootId = typeof root.$id === 'string' ? resolveUri(root.$id, ANON_BASE) : `${ANON_BASE}${anon++}`
    if (!rootId) continue
    const stack = [{ node: root, base: splitFragment(rootId)[0], pointer: '', resourceRoot: root }]
    // Shared subtrees (a DAG built in code) are indexed once, so indexing is
    // linear in distinct nodes rather than exponential in paths.
    const visited = new Set()
    while (stack.length) {
      const { node, base: parentBase, pointer, resourceRoot } = stack.pop()
      if (node === null || typeof node !== 'object') continue
      if (visited.has(node)) continue
      visited.add(node)
      let base = parentBase
      let resRoot = resourceRoot
      let ptr = pointer
      if (!Array.isArray(node) && typeof node.$id === 'string') {
        const abs = resolveUri(node.$id, parentBase)
        if (abs) {
          base = splitFragment(abs)[0]
          resRoot = node
          ptr = ''
          if (!resources.has(base)) resources.set(base, node)
        }
      }
      if (!Array.isArray(node)) {
        baseOf.set(node, base)
        pointerOf.set(node, ptr)
        if (typeof node.$anchor === 'string') anchors.set(`${base}#${node.$anchor}`, node)
      }
      if (node === root && !resources.has(base)) resources.set(base, root)
      for (const key of Object.keys(node)) {
        // Skip value-bearing keywords whose contents are data, not schemas.
        if (!Array.isArray(node) && (key === 'const' || key === 'enum' || key === 'default' || key === 'examples')) continue
        const child = node[key]
        if (child !== null && typeof child === 'object') {
          stack.push({ node: child, base, pointer: appendPointer(ptr, key), resourceRoot: resRoot })
        }
      }
    }
  }
  return { resources, anchors, baseOf, pointerOf }
}

/**
 * Create a validator bound to a set of schema documents.
 *
 * Options:
 *   schemas:  array of schema documents (each ideally with an absolute `$id`)
 *   formats:  extra `{ name: (s) => boolean }` format checkers
 *   limits:   `{ maxDepth, maxNodes, maxStringBytes, maxErrors }`
 *   stepBudget: max keyword evaluations per call (fail-closed when exceeded)
 *   unknownFormat: 'error' (default) | 'ignore'
 */
export function createValidator({ schemas = [], formats = null, limits = {}, stepBudget = DEFAULT_STEP_BUDGET, unknownFormat = 'error' } = {}) {
  const docs = Array.isArray(schemas) ? schemas.slice() : []
  const index = indexSchemas(docs)
  const lim = normalizeLimits(limits)
  const regexCache = new Map()
  const budget = Number.isInteger(stepBudget) && stepBudget > 0 ? stepBudget : DEFAULT_STEP_BUDGET

  function compilePattern(src, schemaPath) {
    if (regexCache.has(src)) return regexCache.get(src)
    let re
    try {
      re = new RegExp(src, 'u')
    } catch {
      throw new SchemaFault(`invalid pattern ${JSON.stringify(src)}`, schemaPath)
    }
    regexCache.set(src, re)
    return re
  }

  function locate(uri) {
    const [docUri, frag] = splitFragment(uri)
    const doc = index.resources.get(docUri)
    if (!doc) return { status: /^https?:/i.test(docUri) ? 'remote' : 'missing' }
    const fragment = decodeFragment(frag)
    if (fragment === '') return { status: 'ok', node: doc, base: docUri, pointer: '' }
    if (fragment.startsWith('/')) {
      const hit = resolvePointer(doc, fragment)
      if (!hit.found) return { status: 'missing' }
      return { status: 'ok', node: hit.value, base: index.baseOf.get(hit.value) ?? docUri, pointer: fragment }
    }
    const anchored = index.anchors.get(`${docUri}#${fragment}`)
    if (!anchored) return { status: 'missing' }
    return { status: 'ok', node: anchored, base: docUri, pointer: index.pointerOf.get(anchored) ?? '' }
  }

  function resolveTarget(target) {
    if (typeof target === 'string') {
      const abs = resolveUri(target, ANON_BASE)
      if (!abs) return { status: 'missing' }
      return locate(abs)
    }
    if (target === true || target === false) return { status: 'ok', node: target, base: ANON_BASE, pointer: '' }
    if (target && typeof target === 'object') {
      let base = index.baseOf.get(target)
      if (!base) {
        // Ad-hoc schema: index on the fly (not cached globally).
        const local = indexSchemas([target])
        for (const [k, v] of local.resources) if (!index.resources.has(k)) index.resources.set(k, v)
        for (const [k, v] of local.anchors) if (!index.anchors.has(k)) index.anchors.set(k, v)
        base = local.baseOf.get(target) ?? ANON_BASE
        const walk = [target]
        const walked = new Set()
        while (walk.length) {
          const n = walk.pop()
          if (n && typeof n === 'object' && !walked.has(n)) {
            walked.add(n)
            if (!Array.isArray(n)) {
              if (!index.baseOf.has(n)) index.baseOf.set(n, local.baseOf.get(n) ?? base)
              if (!index.pointerOf.has(n)) index.pointerOf.set(n, local.pointerOf.get(n) ?? '')
            }
            for (const v of Object.values(n)) walk.push(v)
          }
        }
      }
      return { status: 'ok', node: target, base, pointer: index.pointerOf.get(target) ?? '' }
    }
    return { status: 'invalid' }
  }

  function validate(target, instance, options = {}) {
    const maxErrors = Number.isInteger(options.maxErrors) && options.maxErrors > 0 ? options.maxErrors : lim.maxErrors
    const pre = inspectInstance(instance, lim)
    if (!pre.ok) {
      return freezeResult(false, pre.errors.slice(0, maxErrors), { steps: 0, nodes: pre.stats.nodes, hostile: true })
    }
    const found = resolveTarget(target)
    if (found.status !== 'ok') {
      const code = found.status === 'remote' ? 'ref_remote_denied' : found.status === 'invalid' ? 'schema_invalid' : 'ref_unresolved'
      return freezeResult(false, [makeError(code, { keyword: '$ref', params: { ref: String(target) } })], {
        steps: 0,
        nodes: pre.stats.nodes,
      })
    }
    const state = { steps: 0, refStack: [] }
    try {
      const errors = evaluate(found.node, instance, {
        base: found.base,
        schemaPointer: found.pointer,
        instancePath: '',
        depth: 0,
        state,
        cap: maxErrors,
      })
      return freezeResult(errors.length === 0, errors.slice(0, maxErrors), { steps: state.steps, nodes: pre.stats.nodes })
    } catch (err) {
      if (err instanceof BudgetFault) {
        return freezeResult(false, [makeError('budget_exceeded', { keyword: 'budget', params: { limit: budget } })], {
          steps: state.steps,
          nodes: pre.stats.nodes,
        })
      }
      if (err instanceof SchemaFault) {
        return freezeResult(false, [makeError('schema_invalid', { schemaPath: err.schemaPath, keyword: 'schema', params: { detail: err.message } })], {
          steps: state.steps,
          nodes: pre.stats.nodes,
        })
      }
      return freezeResult(false, [makeError('schema_invalid', { keyword: 'internal', params: { detail: 'validator fault' } })], {
        steps: state.steps,
        nodes: pre.stats.nodes,
      })
    }
  }

  function tick(state) {
    state.steps++
    if (state.steps > budget) throw new BudgetFault()
  }

  function sp(ctx, ...tokens) {
    let p = ctx.schemaPointer
    for (const t of tokens) p = appendPointer(p, t)
    return `${ctx.base}#${p}`
  }

  function child(ctx, schemaTokens, instanceToken, extra = {}) {
    let p = ctx.schemaPointer
    for (const t of schemaTokens) p = appendPointer(p, t)
    return {
      ...ctx,
      schemaPointer: p,
      instancePath: instanceToken === undefined ? ctx.instancePath : appendPointer(ctx.instancePath, instanceToken),
      depth: instanceToken === undefined ? ctx.depth : ctx.depth + 1,
      ...extra,
    }
  }

  function isValid(schema, instance, ctx) {
    return evaluate(schema, instance, { ...ctx, cap: 1 }).length === 0
  }

  function evaluate(schema, instance, ctx) {
    tick(ctx.state)
    if (schema === true) return []
    if (schema === false) {
      return [makeError('false_schema', { instancePath: ctx.instancePath, schemaPath: sp(ctx), keyword: 'false' })]
    }
    if (schema === null || typeof schema !== 'object' || Array.isArray(schema)) {
      throw new SchemaFault('schema must be an object or boolean', sp(ctx))
    }
    if (ctx.depth > lim.maxDepth) {
      return [makeError('depth_exceeded', { instancePath: ctx.instancePath, schemaPath: sp(ctx), keyword: 'depth', params: { limit: lim.maxDepth } })]
    }
    // An embedded $id switches the base URI for everything beneath it.
    if (typeof schema.$id === 'string' && ctx.schemaPointer !== '') {
      const b = index.baseOf.get(schema)
      if (b) ctx = { ...ctx, base: b, schemaPointer: '' }
    }

    const errors = []
    const add = (e) => {
      if (errors.length < ctx.cap) errors.push(e)
    }
    const addAll = (list) => {
      for (const e of list) {
        if (errors.length >= ctx.cap) break
        errors.push(e)
      }
    }
    const err = (code, keyword, params = {}, schemaTokens = [keyword]) =>
      add(makeError(code, { instancePath: ctx.instancePath, schemaPath: sp(ctx, ...schemaTokens), keyword, params }))
    const full = () => errors.length >= ctx.cap

    // --- $ref -----------------------------------------------------------
    if (typeof schema.$ref === 'string') {
      const abs = resolveUri(schema.$ref, ctx.base)
      const target = abs ? locate(abs) : { status: 'missing' }
      if (target.status !== 'ok') {
        err(target.status === 'remote' ? 'ref_remote_denied' : 'ref_unresolved', '$ref', { ref: schema.$ref })
      } else {
        const key = `${abs}@${ctx.instancePath}`
        if (ctx.state.refStack.includes(key)) {
          err('ref_cycle', '$ref', { ref: schema.$ref })
        } else {
          ctx.state.refStack.push(key)
          try {
            addAll(evaluate(target.node, instance, { ...ctx, base: target.base, schemaPointer: target.pointer }))
          } finally {
            ctx.state.refStack.pop()
          }
        }
      }
      if (full()) return errors
    }

    const t = jsonTypeOf(instance)

    // --- type / const / enum ------------------------------------------
    if (schema.type !== undefined) {
      const types = Array.isArray(schema.type) ? schema.type : [schema.type]
      const okType = types.some((ty) => ty === t || (ty === 'number' && t === 'integer'))
      if (!okType) err('type_mismatch', 'type', { expected: types, found: t })
    }
    if (Object.prototype.hasOwnProperty.call(schema, 'const') && !jsonEqual(instance, schema.const)) {
      err('const_mismatch', 'const', { expected: schema.const })
    }
    if (Array.isArray(schema.enum) && !schema.enum.some((v) => jsonEqual(v, instance))) {
      err('enum_mismatch', 'enum', { allowed: schema.enum.length <= 32 ? schema.enum : schema.enum.slice(0, 32) })
    }
    if (full()) return errors

    // --- numbers ----------------------------------------------------------
    if (t === 'number' || t === 'integer') {
      if (typeof schema.minimum === 'number' && instance < schema.minimum) err('number_too_small', 'minimum', { limit: schema.minimum })
      if (typeof schema.maximum === 'number' && instance > schema.maximum) err('number_too_large', 'maximum', { limit: schema.maximum })
      if (typeof schema.exclusiveMinimum === 'number' && instance <= schema.exclusiveMinimum) {
        err('number_exclusive_min', 'exclusiveMinimum', { limit: schema.exclusiveMinimum })
      }
      if (typeof schema.exclusiveMaximum === 'number' && instance >= schema.exclusiveMaximum) {
        err('number_exclusive_max', 'exclusiveMaximum', { limit: schema.exclusiveMaximum })
      }
      if (typeof schema.multipleOf === 'number' && schema.multipleOf > 0 && !isMultipleOf(instance, schema.multipleOf)) {
        err('multiple_of', 'multipleOf', { divisor: schema.multipleOf })
      }
    }

    // --- strings ----------------------------------------------------------
    if (t === 'string') {
      const needLen = schema.minLength !== undefined || schema.maxLength !== undefined
      const len = needLen ? codePointLength(instance) : 0
      if (Number.isInteger(schema.minLength) && len < schema.minLength) err('string_too_short', 'minLength', { limit: schema.minLength, length: len })
      if (Number.isInteger(schema.maxLength) && len > schema.maxLength) err('string_too_long', 'maxLength', { limit: schema.maxLength, length: len })
      if (typeof schema.pattern === 'string') {
        const re = compilePattern(schema.pattern, sp(ctx, 'pattern'))
        if (!re.test(instance)) err('pattern_mismatch', 'pattern', { pattern: schema.pattern })
      }
      if (typeof schema.format === 'string') {
        const r = checkFormat(schema.format, instance, formats)
        if (!r.known) {
          if (unknownFormat !== 'ignore') err('format_unknown', 'format', { format: schema.format })
        } else if (!r.valid) err('format_invalid', 'format', { format: schema.format })
      }
    }
    if (full()) return errors

    // --- arrays -----------------------------------------------------------
    if (t === 'array') {
      if (Number.isInteger(schema.minItems) && instance.length < schema.minItems) err('array_too_short', 'minItems', { limit: schema.minItems, length: instance.length })
      if (Number.isInteger(schema.maxItems) && instance.length > schema.maxItems) err('array_too_long', 'maxItems', { limit: schema.maxItems, length: instance.length })
      if (schema.uniqueItems === true) {
        const dup = firstDuplicate(instance)
        if (dup) err('items_not_unique', 'uniqueItems', { indices: dup })
      }
      let prefixLen = 0
      if (Array.isArray(schema.prefixItems)) {
        prefixLen = schema.prefixItems.length
        for (let i = 0; i < Math.min(prefixLen, instance.length) && !full(); i++) {
          addAll(evaluate(schema.prefixItems[i], instance[i], child(ctx, ['prefixItems', i], i)))
        }
      }
      if (schema.items !== undefined) {
        for (let i = prefixLen; i < instance.length && !full(); i++) {
          if (schema.items === false) {
            add(makeError('additional_item', { instancePath: appendPointer(ctx.instancePath, i), schemaPath: sp(ctx, 'items'), keyword: 'items', params: { index: i } }))
          } else {
            addAll(evaluate(schema.items, instance[i], child(ctx, ['items'], i)))
          }
        }
      }
      if (schema.contains !== undefined) {
        let matches = 0
        for (let i = 0; i < instance.length; i++) {
          if (isValid(schema.contains, instance[i], child(ctx, ['contains'], i))) matches++
        }
        const min = Number.isInteger(schema.minContains) ? schema.minContains : 1
        if (matches < min) err('contains_missing', 'contains', { matches, minContains: min })
        if (Number.isInteger(schema.maxContains) && matches > schema.maxContains) {
          err('contains_too_many', 'maxContains', { matches, maxContains: schema.maxContains })
        }
      }
    }
    if (full()) return errors

    // --- objects ----------------------------------------------------------
    if (t === 'object') {
      const keys = Object.keys(instance)
      if (Number.isInteger(schema.minProperties) && keys.length < schema.minProperties) {
        err('object_too_few_properties', 'minProperties', { limit: schema.minProperties, count: keys.length })
      }
      if (Number.isInteger(schema.maxProperties) && keys.length > schema.maxProperties) {
        err('object_too_many_properties', 'maxProperties', { limit: schema.maxProperties, count: keys.length })
      }
      if (Array.isArray(schema.required)) {
        for (const r of schema.required) {
          if (!Object.prototype.hasOwnProperty.call(instance, r)) {
            add(makeError('required_missing', { instancePath: appendPointer(ctx.instancePath, r), schemaPath: sp(ctx, 'required'), keyword: 'required', params: { property: r } }))
          }
        }
      }
      if (schema.dependentRequired && typeof schema.dependentRequired === 'object') {
        for (const [trigger, needs] of Object.entries(schema.dependentRequired)) {
          if (!Object.prototype.hasOwnProperty.call(instance, trigger) || !Array.isArray(needs)) continue
          for (const n of needs) {
            if (!Object.prototype.hasOwnProperty.call(instance, n)) {
              add(makeError('dependent_required', { instancePath: appendPointer(ctx.instancePath, n), schemaPath: sp(ctx, 'dependentRequired', trigger), keyword: 'dependentRequired', params: { property: n, because: trigger } }))
            }
          }
        }
      }
      if (schema.propertyNames !== undefined) {
        for (const k of keys) {
          if (full()) break
          const nameErrors = evaluate(schema.propertyNames, k, child(ctx, ['propertyNames'], undefined))
          if (nameErrors.length) {
            add(makeError('property_name_invalid', { instancePath: appendPointer(ctx.instancePath, k), schemaPath: sp(ctx, 'propertyNames'), keyword: 'propertyNames', params: { property: k, cause: nameErrors[0].code } }))
          }
        }
      }
      const props = schema.properties && typeof schema.properties === 'object' ? schema.properties : null
      const patterns = schema.patternProperties && typeof schema.patternProperties === 'object' ? Object.keys(schema.patternProperties) : []
      const compiled = patterns.map((p) => [p, compilePattern(p, sp(ctx, 'patternProperties', p))])
      for (const k of keys) {
        if (full()) break
        let matched = false
        if (props && Object.prototype.hasOwnProperty.call(props, k)) {
          matched = true
          addAll(evaluate(props[k], instance[k], child(ctx, ['properties', k], k)))
        }
        for (const [src, re] of compiled) {
          if (re.test(k)) {
            matched = true
            addAll(evaluate(schema.patternProperties[src], instance[k], child(ctx, ['patternProperties', src], k)))
          }
        }
        if (!matched && schema.additionalProperties !== undefined) {
          if (schema.additionalProperties === false) {
            add(makeError('additional_property', { instancePath: appendPointer(ctx.instancePath, k), schemaPath: sp(ctx, 'additionalProperties'), keyword: 'additionalProperties', params: { property: k } }))
          } else {
            addAll(evaluate(schema.additionalProperties, instance[k], child(ctx, ['additionalProperties'], k)))
          }
        }
      }
      if (schema.dependentSchemas && typeof schema.dependentSchemas === 'object') {
        for (const [trigger, sub] of Object.entries(schema.dependentSchemas)) {
          if (full()) break
          if (Object.prototype.hasOwnProperty.call(instance, trigger)) {
            addAll(evaluate(sub, instance, child(ctx, ['dependentSchemas', trigger], undefined)))
          }
        }
      }
    }
    if (full()) return errors

    // --- applicators ------------------------------------------------------
    if (Array.isArray(schema.allOf)) {
      const failed = []
      for (let i = 0; i < schema.allOf.length; i++) {
        const sub = evaluate(schema.allOf[i], instance, child(ctx, ['allOf', i], undefined))
        if (sub.length) {
          failed.push(i)
          addAll(sub)
        }
        if (full()) break
      }
      if (failed.length && !full()) err('all_of_failed', 'allOf', { failed })
    }
    if (Array.isArray(schema.anyOf) && !full()) {
      const detail = []
      let any = false
      for (let i = 0; i < schema.anyOf.length; i++) {
        const sub = evaluate(schema.anyOf[i], instance, child(ctx, ['anyOf', i], undefined, { cap: MAX_BRANCH_DETAIL }))
        if (sub.length === 0) {
          any = true
          break
        }
        detail.push(summarize(sub))
      }
      if (!any) err('any_of_none', 'anyOf', { branches: detail })
    }
    if (Array.isArray(schema.oneOf) && !full()) {
      const passing = []
      const detail = []
      for (let i = 0; i < schema.oneOf.length; i++) {
        const sub = evaluate(schema.oneOf[i], instance, child(ctx, ['oneOf', i], undefined, { cap: MAX_BRANCH_DETAIL }))
        if (sub.length === 0) passing.push(i)
        else detail.push(summarize(sub))
      }
      if (passing.length === 0) err('one_of_none', 'oneOf', { branches: detail })
      else if (passing.length > 1) err('one_of_multiple', 'oneOf', { matched: passing })
    }
    if (schema.not !== undefined && !full()) {
      if (isValid(schema.not, instance, child(ctx, ['not'], undefined))) err('not_failed', 'not')
    }
    if (schema.if !== undefined && !full()) {
      const cond = isValid(schema.if, instance, child(ctx, ['if'], undefined))
      if (cond && schema.then !== undefined) {
        const sub = evaluate(schema.then, instance, child(ctx, ['then'], undefined))
        if (sub.length) {
          addAll(sub)
          err('if_then_failed', 'then')
        }
      } else if (!cond && schema.else !== undefined) {
        const sub = evaluate(schema.else, instance, child(ctx, ['else'], undefined))
        if (sub.length) {
          addAll(sub)
          err('if_else_failed', 'else')
        }
      }
    }
    return errors
  }

  return Object.freeze({
    validate,
    has: (uri) => {
      const abs = resolveUri(uri, ANON_BASE)
      return Boolean(abs) && locate(abs).status === 'ok'
    },
    ids: () => Object.freeze([...index.resources.keys()].filter((k) => !k.startsWith(ANON_BASE))),
    anchors: () => Object.freeze([...index.anchors.keys()]),
    limits: lim,
  })
}

function summarize(errors) {
  return errors.slice(0, MAX_BRANCH_DETAIL).map((e) => ({ code: e.code, instancePath: e.instancePath }))
}

function freezeResult(valid, errors, stats) {
  return Object.freeze({ valid, errors: Object.freeze(errors), stats: Object.freeze(stats) })
}

export function codePointLength(s) {
  let n = 0
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i)
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      const d = s.charCodeAt(i + 1)
      if (d >= 0xdc00 && d <= 0xdfff) i++
    }
    n++
  }
  return n
}

export function isMultipleOf(value, divisor) {
  const q = value / divisor
  if (!Number.isFinite(q)) return false
  if (Number.isInteger(q)) return true
  return Math.abs(q - Math.round(q)) < 1e-9 * Math.max(1, Math.abs(q))
}

/** One-shot convenience: validate `instance` against a standalone schema. */
export function validateOnce(schema, instance, options = {}) {
  try {
    return createValidator({ ...options, schemas: [schema] }).validate(schema, instance, options)
  } catch {
    return freezeResult(false, [makeError('schema_invalid', { keyword: 'internal' })], { steps: 0, nodes: 0 })
  }
}
