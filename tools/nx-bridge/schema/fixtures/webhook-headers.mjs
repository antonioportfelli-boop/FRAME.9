/** Golden fixtures for webhook-headers.json. */
const SIG = '9b2ecf99d5ef3a949fe9ecab8f86f408b84c63f8eff6fbe63c4493d3e000121b'
const base = { 'content-type': 'application/json', 'x-nx-signature': SIG }
const GH_DELIVERY = '72d3162e-cc78-11e3-81ab-4c9367dc0958'

export default Object.freeze({
  schema: 'webhook-headers',
  valid: [
    { name: 'nx signature only', value: { 'x-nx-signature': SIG } },
    { name: 'nx signature with sha256= prefix', value: { 'x-nx-signature': `sha256=${SIG}` } },
    { name: 'capitalised nx header', value: { 'X-Nx-Signature': SIG, 'Content-Type': 'application/json; charset=utf-8' } },
    { name: 'github delivery', value: { 'x-hub-signature-256': `sha256=${SIG}`, 'x-github-event': 'pull_request', 'x-github-delivery': GH_DELIVERY } },
    { name: 'nx delivery and timestamp', value: { ...base, 'x-nx-delivery': '4f0c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f', 'x-nx-timestamp': '2026-11-29T04:15:00Z' } },
    { name: 'netlify event plus unknown benign header', value: { ...base, 'x-netlify-event': 'deploy_succeeded', 'user-agent': 'Netlify' } },
  ],
  invalid: [
    { name: 'no signature header', value: { 'content-type': 'application/json' }, codes: ['any_of_none'] },
    { name: 'empty header map', value: {}, codes: ['object_too_few_properties'] },
    { name: 'signature upper-case hex', value: { 'x-nx-signature': SIG.toUpperCase() }, codes: ['pattern_mismatch'] },
    { name: 'signature too short', value: { 'x-nx-signature': SIG.slice(0, 40) }, codes: ['pattern_mismatch'] },
    { name: 'authorization header present', value: { ...base, authorization: 'x' }, codes: ['false_schema'] },
    { name: 'cookie header present', value: { ...base, Cookie: 'sid=1' }, codes: ['false_schema'] },
    { name: 'non-json content type', value: { ...base, 'content-type': 'text/html' }, codes: ['pattern_mismatch'] },
    { name: 'header name with space', value: { ...base, 'x bad': 'v' }, codes: ['property_name_invalid'] },
    { name: 'header name with CRLF (smuggling)', value: { ...base, 'x-a\r\nx-b': 'v' }, codes: ['property_name_invalid'] },
    { name: 'header value not a string', value: { ...base, 'x-retry': 3 }, codes: ['type_mismatch'] },
    { name: 'github event without delivery id', value: { 'x-hub-signature-256': `sha256=${SIG}`, 'x-github-event': 'push' }, codes: ['dependent_required'] },
    { name: 'unknown github event', value: { 'x-hub-signature-256': `sha256=${SIG}`, 'x-github-event': 'release', 'x-github-delivery': GH_DELIVERY }, codes: ['enum_mismatch'] },
    { name: 'bad delivery uuid', value: { ...base, 'x-nx-delivery': 'not-a-uuid' }, codes: ['format_invalid'] },
    { name: 'oversized header value', value: { ...base, 'x-big': 'a'.repeat(8193) }, codes: ['string_too_long'] },
  ],
})
