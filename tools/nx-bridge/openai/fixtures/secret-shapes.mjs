/**
 * Secret-SHAPED test values, assembled at runtime from harmless parts so the
 * repository never contains a literal credential-looking string. None of
 * these are real credentials; they are deterministic filler characters.
 */

const fill = (ch, n) => ch.repeat(n)

export const FAKE = Object.freeze({
  openai: ['sk', fill('x', 28)].join('-'),
  openaiProject: ['sk', 'proj', fill('Q', 30)].join('-'),
  github: ['ghp', fill('A', 36)].join('_'),
  githubPat: ['github', 'pat', fill('B', 30)].join('_'),
  netlify: ['nfp', fill('C', 30)].join('_'),
  bearer: ['Bearer', fill('d', 32)].join(' '),
  aws: ['AKIA', fill('Z', 16)].join(''),
  slack: ['xoxb', fill('1', 12), fill('e', 12)].join('-'),
  privateKey: ['-----BEGIN', 'PRIVATE', 'KEY-----'].join(' '),
  jwt: ['eyJ' + fill('a', 12), 'eyJ' + fill('b', 12), fill('c', 16)].join('.'),
  urlCreds: ['https://', 'user', ':', fill('p', 8), '@', 'example.invalid/'].join(''),
  assignment: ['api_key', '=', fill('k', 20)].join(''),
})

export const FAKE_KINDS = Object.freeze({
  openai: 'openai_key',
  openaiProject: 'openai_key',
  github: 'github_token',
  githubPat: 'github_pat',
  netlify: 'netlify_token',
  bearer: 'bearer',
  aws: 'aws_access_key',
  slack: 'slack_token',
  privateKey: 'private_key',
  jwt: 'jwt',
  urlCreds: 'url_credentials',
  assignment: 'assignment',
})
