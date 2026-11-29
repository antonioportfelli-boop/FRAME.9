/**
 * OpenAI webhook-event fixtures for the deterministic mock. Model names are
 * labels only; nothing here claims a live call happened.
 */

export function completionEvent({ type = 'response.completed', model = 'gpt-4o-mini', text = 'mock completion text', createdAt = 1764390600, ...overrides } = {}) {
  return {
    id: 'evt_mock0000000000000001',
    object: 'event',
    created_at: createdAt,
    type,
    data: {
      id: 'resp_mock0000000000000001',
      model,
      status: type === 'response.completed' ? 'completed' : type.slice('response.'.length),
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }],
      usage: { input_tokens: 12, output_tokens: 5, total_tokens: 17 },
    },
    ...overrides,
  }
}
