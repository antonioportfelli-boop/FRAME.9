/** Golden fixtures for openai-request.json and openai-response.json. Mock model ids only; no live calls. */
import { SECRET_SHAPES } from './constants.mjs'

const req = { requestId: 'req-3', model: 'gpt-4o-mini', messages: [{ role: 'user', content: 'Summarise PR #49' }], seed: 'seed-3' }
const q = (patch) => ({ ...req, ...patch })

export const openaiRequest = Object.freeze({
  schema: 'openai-request',
  valid: [
    { name: 'minimal mock request', value: { messages: [{ role: 'user', content: 'hello' }] } },
    { name: 'seeded request with budget', value: q({ budget: { maxTokens: 512, maxCalls: 2 } }) },
    { name: 'system + user + assistant turns', value: q({ model: 'gpt-4.1', messages: [{ role: 'system', content: 'Be terse.' }, { role: 'user', content: 'Status?' }, { role: 'assistant', content: 'Green.' }] }) },
    { name: 'tool turn carries tool_call_id', value: q({ messages: [{ role: 'user', content: 'x' }, { role: 'tool', content: '{"ok":true}', tool_call_id: 'call_1' }] }) },
    { name: 'tools declared', value: q({ tools: [{ type: 'function', function: { name: 'get_repo', description: 'Read repo metadata', parameters: { type: 'object' } } }] }) },
    { name: 'live mode is a valid shape (denied at runtime)', value: q({ mode: 'live' }) },
    { name: 'o4-mini with temperature', value: q({ model: 'o4-mini', temperature: 0 }) },
  ],
  invalid: [
    { name: 'empty messages', value: q({ messages: [] }), codes: ['array_too_short'] },
    { name: 'missing messages', value: { model: 'gpt-4o' }, codes: ['required_missing'] },
    { name: 'unknown role', value: q({ messages: [{ role: 'developer', content: 'x' }] }), codes: ['enum_mismatch'] },
    { name: 'non-string content', value: q({ messages: [{ role: 'user', content: 42 }] }), codes: ['type_mismatch'] },
    ...SECRET_SHAPES.map((s, i) => ({ name: `secret-shaped content #${i + 1}`, value: q({ messages: [{ role: 'user', content: `use ${s} please` }] }), codes: ['not_failed'] })),
    { name: 'unknown model', value: q({ model: 'gpt-5-ultra' }), codes: ['enum_mismatch'] },
    { name: 'budget over limit', value: q({ budget: { maxTokens: 1_000_000 } }), codes: ['number_too_large'] },
    { name: 'budget zero', value: q({ budget: { maxTokens: 0 } }), codes: ['number_too_small'] },
    { name: 'tools not objects', value: q({ tools: ['get_repo'] }), codes: ['type_mismatch'] },
    { name: 'tool type not function', value: q({ tools: [{ type: 'code', function: { name: 'x' } }] }), codes: ['const_mismatch'] },
    { name: 'tool turn missing tool_call_id', value: q({ messages: [{ role: 'tool', content: 'x' }] }), codes: ['required_missing'] },
    { name: 'tool_call_id on user turn', value: q({ messages: [{ role: 'user', content: 'x', tool_call_id: 'c' }] }), codes: ['not_failed'] },
    { name: 'unknown mode', value: q({ mode: 'stream' }), codes: ['enum_mismatch'] },
    { name: 'content too long', value: q({ messages: [{ role: 'user', content: 'a'.repeat(32769) }] }), codes: ['string_too_long'] },
    { name: 'temperature out of range', value: q({ temperature: 3 }), codes: ['number_too_large'] },
    { name: 'unexpected api key field', value: q({ apiKey: 'x' }), codes: ['additional_property'] },
  ],
})

const mockOut = {
  source: 'mock',
  model: 'gpt-4o-mini',
  text: 'mock:gpt-4o-mini:2684aace4e1d1919d16f28db',
  usage: { prompt: 1, completion: 1, total: 2, maxTokens: 256 },
  digest: '2684aace4e1d1919d16f28dbee309be6b2fd13d07abecc1c82283bd9fc893b2f',
}

export const openaiResponse = Object.freeze({
  schema: 'openai-response',
  valid: [
    { name: 'deterministic mock', value: mockOut },
    { name: 'mock for gpt-4.1', value: { ...mockOut, model: 'gpt-4.1', text: 'mock:gpt-4.1:0123456789abcdef01234567' } },
    { name: 'transport body redacted', value: { source: 'transport', body: { id: 'chatcmpl-1', authorization: '[REDACTED]' } } },
    { name: 'transport null body', value: { source: 'transport', body: null } },
  ],
  invalid: [
    { name: 'source live', value: { ...mockOut, source: 'live' }, codes: ['one_of_none'] },
    { name: 'mock text not derived from digest', value: { ...mockOut, text: 'Hello from GPT' }, codes: ['one_of_none'] },
    { name: 'usage negative', value: { ...mockOut, usage: { ...mockOut.usage, prompt: -1 } }, codes: ['one_of_none'] },
    { name: 'transport body carries token', value: { source: 'transport', body: { note: 'sk-' + 'FAKEFAKEFAKEFAKE1234' } }, codes: ['one_of_none'] },
    { name: 'mixed shape', value: { ...mockOut, body: {} }, codes: ['one_of_none'] },
  ],
})

export const openaiAnchors = Object.freeze([
  {
    schema: 'openai-response#chatCompletion',
    value: { id: 'chatcmpl-abc123', object: 'chat.completion', created: 1790388538, model: 'gpt-4o-mini', choices: [{ index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } },
    valid: true,
  },
  { schema: 'openai-response#chatCompletion', value: { id: 'chatcmpl-abc123', object: 'chat.completion', model: 'gpt-4o', choices: [] }, valid: false, codes: ['array_too_short'] },
  { schema: 'openai-request#transportRequest', value: { model: 'gpt-4o', messages: [{ role: 'user', content: 'x' }], requestId: 'r' }, valid: true },
  { schema: 'openai-request#budget', value: { maxTokens: 10, extra: 1 }, valid: false, codes: ['additional_property'] },
])
