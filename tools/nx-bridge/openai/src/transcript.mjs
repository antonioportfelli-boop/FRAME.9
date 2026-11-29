/**
 * Redacted transcript rendering: plain text, Markdown, and JSON Lines.
 * All content passes through the secret redactor; tool arguments are
 * rendered as compact JSON; nothing is written to disk by this module.
 */
import { redactDeep, redactText } from './secrets.mjs'

export const TRANSCRIPT_FORMATS = Object.freeze(['text', 'markdown', 'jsonl'])

const ROLE_LABEL = Object.freeze({ system: 'System', developer: 'Developer', user: 'User', assistant: 'Assistant', tool: 'Tool' })

function contentText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('\n')
  return ''
}

function callsText(message) {
  if (!Array.isArray(message.tool_calls)) return []
  return message.tool_calls.map((c) => {
    let args = c.function?.arguments ?? ''
    try {
      args = JSON.stringify(redactDeep(JSON.parse(args)))
    } catch {
      args = redactText(String(args))
    }
    return `${c.function?.name ?? '?'}(${args}) [${c.id ?? ''}]`
  })
}

function truncate(text, maxChars) {
  if (!Number.isInteger(maxChars) || maxChars <= 0 || text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}… [+${text.length - maxChars} chars]`
}

/** Return a redacted copy of messages, preserving structure. */
export function redactMessages(messages) {
  return (Array.isArray(messages) ? messages : []).map((m) => redactDeep(m))
}

export function renderTranscript(messages, { format = 'text', title, maxChars } = {}) {
  const list = redactMessages(messages)
  if (format === 'jsonl') return list.map((m) => JSON.stringify(m)).join('\n') + (list.length ? '\n' : '')
  const lines = []
  if (format === 'markdown') {
    if (title) lines.push(`# ${redactText(String(title))}`, '')
    list.forEach((m, i) => {
      const label = ROLE_LABEL[m.role] ?? 'Unknown'
      const suffix = m.role === 'tool' ? ` (answers \`${m.tool_call_id ?? ''}\`)` : ''
      lines.push(`### ${i + 1}. ${label}${suffix}`, '')
      const body = truncate(contentText(m.content), maxChars)
      if (body) lines.push(body, '')
      for (const c of callsText(m)) lines.push(`- tool call: \`${c}\``)
      if (Array.isArray(m.tool_calls)) lines.push('')
    })
    return lines.join('\n').replace(/\n+$/, '\n')
  }
  if (title) lines.push(redactText(String(title)), '')
  for (const m of list) {
    const label = ROLE_LABEL[m.role] ?? 'Unknown'
    const body = truncate(contentText(m.content), maxChars)
    lines.push(`${label}: ${body}`.trimEnd())
    for (const c of callsText(m)) lines.push(`  -> ${c}`)
  }
  return lines.join('\n') + (lines.length ? '\n' : '')
}

/** Count turns by role, for summaries. */
export function transcriptStats(messages) {
  const stats = { total: 0, system: 0, developer: 0, user: 0, assistant: 0, tool: 0, toolCalls: 0 }
  for (const m of Array.isArray(messages) ? messages : []) {
    stats.total += 1
    if (m?.role in stats) stats[m.role] += 1
    if (Array.isArray(m?.tool_calls)) stats.toolCalls += m.tool_calls.length
  }
  return stats
}
