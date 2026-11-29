/**
 * Machine-readable validator error codes for the nx-bridge schema lane.
 *
 * Every error emitted by the validator, the safe JSON reader, the hostile-input
 * inspector and the schema meta-checker carries exactly one of these codes. The
 * codes are stable for `nx-integration/v1`; renaming one is a breaking change.
 */

export const ERROR_CODES = Object.freeze({
  // Type and value keywords
  type_mismatch: 'Instance type is not one of the types the schema allows.',
  const_mismatch: 'Instance is not deep-equal to the `const` value.',
  enum_mismatch: 'Instance is not deep-equal to any `enum` member.',
  false_schema: 'The schema at this location is `false`; no instance is valid.',

  // Object keywords
  required_missing: 'A property listed in `required` is absent.',
  additional_property: 'Property is not allowed by `additionalProperties`.',
  property_name_invalid: 'Property name fails the `propertyNames` schema.',
  object_too_few_properties: 'Object has fewer properties than `minProperties`.',
  object_too_many_properties: 'Object has more properties than `maxProperties`.',
  dependent_required: 'A property required by `dependentRequired` is absent.',

  // String keywords
  string_too_short: 'String has fewer code points than `minLength`.',
  string_too_long: 'String has more code points than `maxLength`.',
  pattern_mismatch: 'String does not match `pattern`.',
  format_invalid: 'String does not satisfy the declared `format`.',
  format_unknown: 'The declared `format` is not registered with the validator.',

  // Number keywords
  number_too_small: 'Number is below `minimum`.',
  number_too_large: 'Number is above `maximum`.',
  number_exclusive_min: 'Number is not strictly above `exclusiveMinimum`.',
  number_exclusive_max: 'Number is not strictly below `exclusiveMaximum`.',
  multiple_of: 'Number is not a multiple of `multipleOf`.',

  // Array keywords
  array_too_short: 'Array has fewer items than `minItems`.',
  array_too_long: 'Array has more items than `maxItems`.',
  items_not_unique: 'Array items are not unique although `uniqueItems` is true.',
  contains_missing: 'Fewer items than required match `contains`.',
  contains_too_many: 'More items than `maxContains` match `contains`.',
  additional_item: 'Item beyond `prefixItems` is rejected by `items: false`.',

  // Applicators
  all_of_failed: 'At least one `allOf` branch failed.',
  any_of_none: 'No `anyOf` branch matched.',
  one_of_none: 'No `oneOf` branch matched.',
  one_of_multiple: 'More than one `oneOf` branch matched.',
  not_failed: 'Instance matched the `not` schema.',
  if_then_failed: 'Instance matched `if` but failed `then`.',
  if_else_failed: 'Instance failed `if` and failed `else`.',

  // References
  ref_unresolved: '`$ref` target could not be resolved in the registry.',
  ref_remote_denied: '`$ref` points to a remote document; network fetch is denied.',
  ref_cycle: '`$ref` chain recursed without consuming instance depth.',

  // Hostile input and resource limits
  depth_exceeded: 'Instance nesting exceeds the configured depth limit.',
  budget_exceeded: 'Validation step budget exhausted; result is fail-closed.',
  node_limit_exceeded: 'Instance has more nodes than the configured limit.',
  string_limit_exceeded: 'A string exceeds the configured byte limit.',
  prototype_key: 'Object carries a prototype-polluting key (`__proto__`, `constructor`, `prototype`).',
  lone_surrogate: 'String or key contains an unpaired UTF-16 surrogate.',
  non_json_value: 'Value is not representable in JSON (function, undefined, NaN, BigInt, symbol, class instance).',
  cycle_detected: 'Instance graph contains a reference cycle.',

  // Raw JSON reader
  json_syntax: 'Raw text is not valid JSON.',
  json_duplicate_key: 'Object literal repeats a key; last-wins parsing would hide data.',
  json_too_large: 'Raw text exceeds the configured length limit.',
  json_not_string: 'Raw input is not a string.',

  // Schema checks
  schema_invalid: 'Schema document violates the supported Draft 2020-12 subset.',
  schema_unknown_keyword: 'Schema uses a keyword the validator does not implement.',
  schema_bad_dialect: 'Schema `$schema` is not Draft 2020-12.',

  // Semantic (cross-field) checks in semantic.mjs
  digest_mismatch: 'Envelope or audit digest does not equal the sha256 of its canonical fields.',
  chain_seq_gap: 'Audit entry seq is not exactly one more than the previous entry.',
  chain_prev_mismatch: 'Audit entry prevDigest does not equal the previous entry digest.',
  signature_missing: 'Receipt carries no signature hex although one is required.',
  signature_mismatch: 'Receipt signature does not equal HMAC-SHA256 of its canonical unsigned fields.',
  version_mismatch: 'Artefact declares an apiVersion other than nx-integration/v1.',
})

export const ERROR_CODE_LIST = Object.freeze(Object.keys(ERROR_CODES))

/** Error codes that indicate the instance itself was hostile or over-limit. */
export const HOSTILE_CODES = Object.freeze([
  'depth_exceeded',
  'budget_exceeded',
  'node_limit_exceeded',
  'string_limit_exceeded',
  'prototype_key',
  'lone_surrogate',
  'non_json_value',
  'cycle_detected',
  'json_duplicate_key',
  'json_too_large',
])

export function isErrorCode(code) {
  return typeof code === 'string' && Object.prototype.hasOwnProperty.call(ERROR_CODES, code)
}

export function describeError(code) {
  return isErrorCode(code) ? ERROR_CODES[code] : null
}

/**
 * Build a frozen error record. `instancePath` and `schemaPath` are RFC 6901
 * JSON pointers (`''` is the document root).
 */
export function makeError(code, { instancePath = '', schemaPath = '', keyword = '', params = {}, message } = {}) {
  const known = isErrorCode(code)
  return Object.freeze({
    code: known ? code : 'schema_invalid',
    instancePath,
    schemaPath,
    keyword,
    params: Object.freeze({ ...params }),
    message: message ?? (known ? ERROR_CODES[code] : `unknown error code ${String(code)}`),
  })
}
