/**
 * Synthetic secret-shaped strings used only to prove redaction.
 * These are not real credentials. They exist so tests can assert they never leak.
 */
export const FAKE_SECRETS = Object.freeze({
  openai: 'sk-abcdefghijklmnopqrstuvwxyz1234567890',
  githubPatClassic: 'ghp_abcdefghijklmnopqrstuvwxyz1234567890',
  githubApp: 'gho_abcdefghijklmnopqrstuvwxyz1234567890',
  githubFineGrained: 'github_pat_abcdefghijklmnopqrstuvwxyz123456',
  netlifyPat: 'nfp_abcdefghijklmnopqrstuvwxyz123456',
  netlifyLegacy: 'nf_abcdefghijklmnopqrstuvwxyz123456',
  bearerGithub: 'Bearer ghp_abcdefghijklmnopqrstuvwxyz1234567890',
  bearerOpenAi: 'Bearer sk-abcdefghijklmnopqrstuvwxyz1234567890',
})

export const FAKE_ENV = Object.freeze({
  GITHUB_TOKEN: FAKE_SECRETS.githubPatClassic,
  GH_TOKEN: FAKE_SECRETS.githubPatClassic,
  NETLIFY_AUTH_TOKEN: FAKE_SECRETS.netlifyPat,
  NETLIFY_TOKEN: FAKE_SECRETS.netlifyLegacy,
  OPENAI_API_KEY: FAKE_SECRETS.openai,
  NX_WEBHOOK_SECRET: 'nx-test-webhook-secret-not-used-in-exports',
})

export const DIRTY_HEADERS = Object.freeze({
  Authorization: FAKE_SECRETS.bearerGithub,
  authorization: FAKE_SECRETS.bearerOpenAi,
  'X-Api-Key': FAKE_SECRETS.openai,
  cookie: `session=${FAKE_SECRETS.githubPatClassic}`,
  'set-cookie': `token=${FAKE_SECRETS.netlifyPat}; Path=/`,
  'x-netlify-token': FAKE_SECRETS.netlifyPat,
  'x-github-token': FAKE_SECRETS.githubApp,
  'openai-api-key': FAKE_SECRETS.openai,
  Accept: 'application/vnd.github+json',
  'x-ratelimit-limit': '5000',
  'x-ratelimit-remaining': '4992',
  'x-ratelimit-reset': '1732860000',
  'x-github-request-id': 'ABCD:1:2:3',
  etag: '"abc123"',
  link: '<https://api.github.com/user/repos?page=2>; rel="next"',
})

export const DIRTY_ATTRIBUTES = Object.freeze({
  token: FAKE_SECRETS.githubPatClassic,
  apiKey: FAKE_SECRETS.openai,
  authorization: FAKE_SECRETS.bearerGithub,
  notes: `please use ${FAKE_SECRETS.netlifyPat} to deploy`,
  nested: Object.freeze({ password: 'hunter2', secret: FAKE_SECRETS.githubFineGrained }),
})

export function secretValues() {
  return Object.values(FAKE_SECRETS)
}
