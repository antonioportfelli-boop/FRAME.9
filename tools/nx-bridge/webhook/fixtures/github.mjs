/**
 * GitHub webhook payload fixtures. Shapes follow the documented webhook
 * payloads, reduced to the fields the normalisers read plus representative
 * noise (emails, avatars, API URLs) that must be dropped. No secrets.
 */

export const FRAME9 = Object.freeze({ owner: 'antonioportfelli-boop', name: 'FRAME.9', full: 'antonioportfelli-boop/FRAME.9' })
export const BASE_SHA = '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed'
export const HEAD_SHA = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
export const ZERO_SHA = '0000000000000000000000000000000000000000'

export function repository(full = FRAME9.full) {
  const [owner, name] = full.split('/')
  return {
    id: 880000001,
    name,
    full_name: full,
    private: false,
    owner: { login: owner, id: 190000001, avatar_url: 'https://avatars.githubusercontent.com/u/190000001' },
    html_url: `https://github.com/${full}`,
    url: `https://api.github.com/repos/${full}`,
    default_branch: 'main',
  }
}

export function sender(loginName = 'antonioportfelli-boop') {
  return { login: loginName, id: 190000001, type: 'User', avatar_url: 'https://avatars.githubusercontent.com/u/190000001' }
}

export function pushPayload(overrides = {}) {
  return {
    ref: 'refs/heads/Forge.-9',
    before: BASE_SHA,
    after: HEAD_SHA,
    created: false,
    deleted: false,
    forced: false,
    base_ref: null,
    compare: `https://github.com/${FRAME9.full}/compare/1ca4dcb99a58...a1b2c3d4e5f6`,
    commits: [
      {
        id: HEAD_SHA,
        tree_id: 'ffffeeeeddddccccbbbbaaaa9999888877776666',
        distinct: true,
        message: 'feat(webhook): add receipt factory\n\nLonger body that must not be copied.',
        timestamp: '2026-11-29T06:30:00+02:00',
        url: `https://github.com/${FRAME9.full}/commit/${HEAD_SHA}`,
        author: { name: 'Antonio Portfelli', email: 'author@example.invalid', username: 'antonioportfelli-boop' },
        committer: { name: 'Antonio Portfelli', email: 'author@example.invalid', username: 'antonioportfelli-boop' },
        added: ['tools/nx-bridge/webhook/src/receipt.mjs'],
        removed: [],
        modified: ['tools/nx-bridge/webhook/README.md'],
      },
    ],
    head_commit: {
      id: HEAD_SHA,
      tree_id: 'ffffeeeeddddccccbbbbaaaa9999888877776666',
      distinct: true,
      message: 'feat(webhook): add receipt factory\n\nLonger body that must not be copied.',
      timestamp: '2026-11-29T06:30:00+02:00',
      author: { name: 'Antonio Portfelli', email: 'author@example.invalid', username: 'antonioportfelli-boop' },
      added: ['tools/nx-bridge/webhook/src/receipt.mjs'],
      removed: [],
      modified: ['tools/nx-bridge/webhook/README.md'],
    },
    pusher: { name: 'antonioportfelli-boop', email: 'author@example.invalid' },
    repository: repository(),
    sender: sender(),
    ...overrides,
  }
}

export function pullRequestPayload(overrides = {}, prOverrides = {}) {
  return {
    action: 'opened',
    number: 52,
    pull_request: {
      id: 2900000052,
      number: 52,
      state: 'open',
      locked: false,
      title: 'feat(nx-bridge): webhook verifier + receipt factory\nsecond line dropped',
      body: 'Free-text body is never copied into receipts.',
      user: { login: 'antonioportfelli-boop', id: 190000001 },
      draft: false,
      merged: false,
      merged_at: null,
      merge_commit_sha: null,
      html_url: `https://github.com/${FRAME9.full}/pull/52`,
      url: `https://api.github.com/repos/${FRAME9.full}/pulls/52`,
      base: { label: 'antonioportfelli-boop:Forge.-9', ref: 'Forge.-9', sha: BASE_SHA, repo: repository() },
      head: { label: 'antonioportfelli-boop:feat/nx-bridge-webhooks', ref: 'feat/nx-bridge-webhooks', sha: HEAD_SHA, repo: repository() },
      additions: 5600,
      deletions: 0,
      changed_files: 40,
      commits: 1,
      labels: [{ id: 1, name: 'nx-bridge' }, { id: 2, name: 'security' }],
      requested_reviewers: [{ login: 'antonioportfelli-boop', id: 190000001 }],
      created_at: '2026-11-29T04:40:00Z',
      updated_at: '2026-11-29T04:41:00Z',
      ...prOverrides,
    },
    repository: repository(),
    sender: sender(),
    ...overrides,
  }
}

export function workflowRunPayload(overrides = {}, runOverrides = {}) {
  return {
    action: 'completed',
    workflow_run: {
      id: 12000000001,
      name: 'CI',
      workflow_id: 99000001,
      path: '.github/workflows/ci.yml',
      run_number: 214,
      run_attempt: 1,
      event: 'pull_request',
      status: 'completed',
      conclusion: 'failure',
      head_branch: 'feat/nx-bridge-webhooks',
      head_sha: HEAD_SHA,
      html_url: `https://github.com/${FRAME9.full}/actions/runs/12000000001`,
      actor: { login: 'antonioportfelli-boop' },
      triggering_actor: { login: 'antonioportfelli-boop' },
      pull_requests: [{ number: 52, url: `https://api.github.com/repos/${FRAME9.full}/pulls/52` }],
      created_at: '2026-11-29T04:42:00Z',
      updated_at: '2026-11-29T04:45:00Z',
      ...runOverrides,
    },
    workflow: { id: 99000001, name: 'CI', path: '.github/workflows/ci.yml' },
    repository: repository(),
    sender: sender(),
    ...overrides,
  }
}
