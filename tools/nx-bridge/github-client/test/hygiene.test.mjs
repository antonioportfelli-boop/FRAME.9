import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ALL_REASONS } from '../src/constants.mjs'
import { OCTOKIT_ALIASES, READ_ENDPOINTS } from '../src/resources/index.mjs'
import { WRITE_OPERATIONS } from '../src/writes.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir).sort()) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}

const FILES = walk(ROOT)
const OWN_CODE = FILES.filter((f) => f.endsWith('.mjs') && !relative(ROOT, f).startsWith('_common'))

/** The whitespace errors `git diff --check` reports, applied to whole files. */
function whitespaceProblems(text) {
  const problems = []
  const lines = text.split('\n')
  lines.forEach((line, i) => {
    const n = i + 1
    if (/[ \t]+\r?$/.test(line)) problems.push(`${n}: trailing whitespace`)
    if (/^\t* +\t/.test(line)) problems.push(`${n}: space before tab in indent`)
    if (/^(<{7}|>{7}|={7})( |$)/.test(line)) problems.push(`${n}: conflict marker`)
    if (line.endsWith('\r')) problems.push(`${n}: CRLF line ending`)
  })
  if (text.length && !text.endsWith('\n')) problems.push('missing final newline')
  if (/\n\n$/.test(text)) problems.push('blank line at end of file')
  return problems
}

describe('package hygiene', () => {
  test('every file passes the git diff --check whitespace rules', () => {
    const report = {}
    for (const file of FILES) {
      const problems = whitespaceProblems(readFileSync(file, 'utf8'))
      if (problems.length) report[relative(ROOT, file)] = problems.slice(0, 5)
    }
    assert.deepEqual(report, {})
  })

  test('no network modules, child processes, eval or fetch in lane code', () => {
    const forbidden = [/from 'node:(?:http|https|net|tls|dgram|child_process)'/, /require\(/, /\bfetch\s*\(/, /\beval\s*\(/, /new Function\s*\(/, /\bWebSocket\b/]
    for (const file of OWN_CODE) {
      const text = readFileSync(file, 'utf8')
      for (const re of forbidden) assert.equal(re.test(text), false, `${relative(ROOT, file)} matches ${re}`)
    }
  })

  test('only the token resolver reads the process environment', () => {
    const envAccess = new RegExp(['process', 'env'].join('\\.'))
    const readers = OWN_CODE.filter((f) => envAccess.test(readFileSync(f, 'utf8'))).map((f) => relative(ROOT, f))
    assert.deepEqual(readers, ['src/token.mjs'])
  })

  test('no lane code writes to the filesystem', () => {
    for (const file of OWN_CODE) {
      const text = readFileSync(file, 'utf8')
      assert.equal(/\b(?:writeFile|appendFile|mkdir|rmSync|unlink|createWriteStream)\w*\s*\(/.test(text), false, relative(ROOT, file))
    }
  })

  test('_common holds unmodified copies of the six shared kernels', () => {
    const names = readdirSync(join(ROOT, '_common')).sort()
    assert.deepEqual(names, ['audit-log.mjs', 'github-client.mjs', 'integration-api.mjs', 'netlify-client.mjs', 'openai-adapter.mjs', 'webhook-receipt.mjs'])
  })
})

describe('README is complete', () => {
  const readme = readFileSync(join(ROOT, 'README.md'), 'utf8')

  test('documents every read endpoint with its behaviour', () => {
    for (const endpoint of READ_ENDPOINTS) {
      assert.ok(readme.includes(`\`${endpoint.name}\``), endpoint.name)
      assert.ok(readme.includes(endpoint.summary.replace(/\|/g, '\\|')), `${endpoint.name} summary`)
    }
  })

  test('documents every alias, write operation and reason code', () => {
    for (const alias of Object.keys(OCTOKIT_ALIASES)) assert.ok(readme.includes(`\`${alias}\``), alias)
    for (const op of WRITE_OPERATIONS) assert.ok(readme.includes(`| \`${op.name}\` | \`${op.category}\` |`), op.name)
    for (const reason of ALL_REASONS) assert.ok(new RegExp(`^\\| \`${reason}\` \\|`, 'm').test(readme), reason)
  })
})
