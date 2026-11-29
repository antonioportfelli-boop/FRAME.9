/**
 * Static guards over the lane's own source: no network modules, no child
 * processes, no eval, no implicit environment reads, no server binding.
 * These guard the "no network / no env token reads" acceptance criteria.
 */
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

async function listFiles(dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) await listFiles(p, out)
    else if (entry.name.endsWith('.mjs')) out.push(p)
  }
  return out
}

async function sources(sub) {
  const files = await listFiles(join(ROOT, sub))
  return Promise.all(files.map(async (f) => ({ file: f.slice(ROOT.length), text: await readFile(f, 'utf8') })))
}

describe('static safety of src/ and fixtures/', () => {
  const forbidden = [
    [/from ['"]node:(http|https|net|tls|dgram|dns|http2|child_process|worker_threads|cluster)['"]/, 'network / process module import'],
    [/require\(/, 'CommonJS require'],
    [/\bfetch\s*\(/, 'fetch call'],
    [/\beval\s*\(/, 'eval'],
    [/new Function\s*\(/, 'Function constructor'],
    [/process\.env/, 'implicit env read'],
    [/\.listen\s*\(/, 'server listen'],
    [/createServer\s*\(/, 'server creation'],
    [/\bexecSync|spawnSync|execFile\b/, 'process execution'],
  ]

  for (const sub of ['src', 'fixtures']) {
    it(`${sub}/ contains no forbidden constructs`, async () => {
      for (const { file, text } of await sources(sub)) {
        const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
        for (const [re, label] of forbidden) assert.equal(re.test(code), false, `${file}: ${label}`)
      }
    })
  }

  it('fixtures contain no credential-shaped strings', async () => {
    const shapes = /\b(sk-[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{8,}|gho_[A-Za-z0-9]{8,}|github_pat_[A-Za-z0-9_]{8,}|nfp_[A-Za-z0-9]{8,}|whsec_[A-Za-z0-9+/=]{8,}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/
    for (const { file, text } of await sources('fixtures')) assert.equal(shapes.test(text), false, file)
  })

  it('every src module declares operational behaviour only as false', async () => {
    for (const { file, text } of await sources('src')) {
      const code = text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
      assert.equal(/operational\s*[:=]\s*true/.test(code), false, file)
    }
  })

  it('_common copies are byte-identical to their recorded hashes', async () => {
    const { createHash } = await import('node:crypto')
    const expected = {
      'integration-api.mjs': '47190aa3c9a839f9438648786f49bfcca6267fafc078307eb71b7359f2c9b3d8',
      'webhook-receipt.mjs': '71420a75968c113922462be7ddb1a48b8ade065246fbae9f59ae03bc57ab7e52',
      'audit-log.mjs': '8e563e28603e53ea8d9ebdd2c47df0fc77e36ce50cb3a45b5d6ea73c07088df3',
    }
    for (const [name, hash] of Object.entries(expected)) {
      const buf = await readFile(join(ROOT, '_common', name))
      assert.equal(createHash('sha256').update(buf).digest('hex'), hash, name)
    }
  })
})
