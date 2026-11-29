/** Golden fixtures for reason-code.json and token-state.json. */

export const reasonCode = Object.freeze({
  schema: 'reason-code',
  valid: ['ok', 'mock', 'denied_side_effect', 'http_403', 'http_418', 'http_503', 'replay', 'schema_unknown', 'hostile_input'].map((v) => ({ name: v, value: v })),
  invalid: [
    { name: 'empty', value: '', codes: ['any_of_none'] },
    { name: 'http 600', value: 'http_600', codes: ['any_of_none'] },
    { name: 'http short', value: 'http_40', codes: ['any_of_none'] },
    { name: 'camelCase', value: 'deniedSideEffect', codes: ['any_of_none'] },
    { name: 'number', value: 403, codes: ['any_of_none'] },
  ],
})

export const tokenState = Object.freeze({
  schema: 'token-state',
  valid: [
    { name: 'absent', value: { present: false, name: null, fingerprint: null } },
    { name: 'github present', value: { present: true, name: 'GITHUB_TOKEN', fingerprint: '0123456789ab' } },
    { name: 'netlify fallback name', value: { present: true, name: 'NETLIFY_TOKEN', fingerprint: 'abcdefabcdef' } },
  ],
  invalid: [
    { name: 'raw token leaked', value: { present: true, name: 'GITHUB_TOKEN', fingerprint: '0123456789ab', token: 'x' }, codes: ['additional_property'] },
    { name: 'present without name', value: { present: true, name: null, fingerprint: '0123456789ab' }, codes: ['type_mismatch'] },
    { name: 'absent with fingerprint', value: { present: false, name: null, fingerprint: '0123456789ab' }, codes: ['type_mismatch'] },
    { name: 'fingerprint too long', value: { present: true, name: 'OPENAI_API_KEY', fingerprint: '0123456789abcdef' }, codes: ['any_of_none'] },
    { name: 'unknown env name', value: { present: true, name: 'AWS_SECRET', fingerprint: '0123456789ab' }, codes: ['enum_mismatch'] },
  ],
})
