/** English prompt fixtures. Plain text only; no secrets, no personal data. */

export const EN_SYSTEM = 'You are a concise assistant for an engineering team. Answer in short sentences.'

export const EN_PROMPTS = Object.freeze([
  Object.freeze({
    id: 'en.summary',
    messages: Object.freeze([
      { role: 'system', content: EN_SYSTEM },
      { role: 'user', content: 'Please write a summary of the release meeting and list the open questions.' },
    ]),
  }),
  Object.freeze({
    id: 'en.plan',
    messages: Object.freeze([
      { role: 'system', content: EN_SYSTEM },
      { role: 'user', content: 'Make a short plan for migrating the build pipeline to Node 22.' },
    ]),
  }),
  Object.freeze({
    id: 'en.followup',
    messages: Object.freeze([
      { role: 'system', content: EN_SYSTEM },
      { role: 'user', content: 'What changed in the deployment checklist?' },
      { role: 'assistant', content: 'Two steps were added: a preview check and a rollback drill.' },
      { role: 'user', content: 'Explain why the rollback drill matters for the release.' },
    ]),
  }),
  Object.freeze({
    id: 'en.developer',
    messages: Object.freeze([
      { role: 'developer', content: 'Prefer bullet lists. Never invent dates.' },
      { role: 'user', content: 'Give me the review steps for a pull request.' },
    ]),
  }),
  Object.freeze({
    id: 'en.parts',
    messages: Object.freeze([
      { role: 'user', content: [{ type: 'text', text: 'Show the owners of each task' }, { type: 'text', text: 'and the key dates.' }] },
    ]),
  }),
])

export function enPrompt(id) {
  const p = EN_PROMPTS.find((x) => x.id === id)
  return p ? p.messages.map((m) => ({ ...m })) : null
}
