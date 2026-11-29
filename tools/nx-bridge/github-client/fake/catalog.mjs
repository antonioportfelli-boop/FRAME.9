/**
 * Fixture catalog for the in-memory fake GitHub server.
 *
 * Provenance:
 * - `surveyed` values (owners, repository names, default branches, head SHAs
 *   and head times) come from the BUILD-NX survey of 2026-11-29 06:15–06:18
 *   Europe/Tallinn recorded in BUILD-NX-COMMAND.md, and from the FRAME.9 clone
 *   used to build this lane (the four FRAME.9 commits in FRAME9_COMMITS).
 * - Every other value (older history, pull requests beyond the surveyed
 *   numbers, issues, runs, languages, topics, file contents) is synthetic and
 *   generated deterministically from the fake server seed. Each repository
 *   lists the fields that are synthetic in `synthetic`.
 *
 * Nothing in this file is a secret: there are no tokens, keys or e-mail
 * addresses, only public account logins and commit identifiers.
 */

export const USER_LOGIN = 'antonioportfelli-boop'
export const ORG_LOGIN = '3XTRINITY-CORPORATION-AND-SOFTWARE'

export const ACCOUNTS = Object.freeze([
  Object.freeze({ login: USER_LOGIN, type: 'User', id: 190000001, name: 'antonioportfelli-boop', publicOrgs: [ORG_LOGIN] }),
  Object.freeze({ login: ORG_LOGIN, type: 'Organization', id: 190000002, name: '3XTRINITY Corporation and Software', members: [USER_LOGIN] }),
  Object.freeze({ login: 'dependabot[bot]', type: 'Bot', id: 49699333, name: 'dependabot[bot]' }),
])

/** Real FRAME.9 commits around the Forge.-9 / main divergence (newest first). */
export const FRAME9_COMMITS = Object.freeze([
  Object.freeze({
    sha: '058293438757c6df5eb6d4d20c6562f1d318caca',
    parents: ['934bb5645f8d45ab35359c94c4a251b8cacc8647'],
    author: USER_LOGIN,
    date: '2026-11-11T23:36:35Z',
    message: 'CSE-01: source-backed cosmic graph contracts (#44)',
    branch: 'main',
    pull: 44,
  }),
  Object.freeze({
    sha: '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed',
    parents: ['cbbd07386629fed7f3f47b4ecc51051800082488'],
    author: 'dependabot[bot]',
    date: '2026-11-11T23:36:07Z',
    message: 'ci: bump actions/checkout from 4 to 7 (#43)',
    branch: 'Forge.-9',
    pull: 43,
  }),
  Object.freeze({
    sha: 'cbbd07386629fed7f3f47b4ecc51051800082488',
    parents: ['934bb5645f8d45ab35359c94c4a251b8cacc8647'],
    author: USER_LOGIN,
    date: '2026-11-11T23:35:38Z',
    message: 'feat: add inactive KRATT_PRIME contract and registry scaffold (#42)',
    branch: 'Forge.-9',
    pull: 42,
  }),
  Object.freeze({
    sha: '934bb5645f8d45ab35359c94c4a251b8cacc8647',
    parents: [],
    author: USER_LOGIN,
    date: '2026-10-30T13:42:50Z',
    message: 'docs: specify shared Wi-Fi Scan Insight v1 for Frame9 and Kratt (#41)',
    branch: null,
    pull: 41,
  }),
])

/**
 * Repository catalog. `branches[].head` is a surveyed SHA when known; `null`
 * means "generate deterministically". `headDate` is the head time in UTC.
 */
export const REPOSITORIES = Object.freeze([
  repo({
    owner: USER_LOGIN,
    name: 'FRAME.9',
    description: 'FRAME.9 application workspace (Vite + TanStack Start)',
    defaultBranch: 'main',
    language: 'TypeScript',
    branches: [
      { name: 'main', head: '058293438757c6df5eb6d4d20c6562f1d318caca', protected: true },
      { name: 'Forge.-9', head: '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed', protected: false },
    ],
    headDate: '2026-11-11T23:36:35Z',
    workflows: ['ci.yml', 'frame9-host-probe.yml', 'kratt-memory.yml', 'kratt-topology.yml'],
    workBranch: 'Forge.-9',
    openPulls: [49, 50, 51, 52, 53, 54],
    notes: 'Primary BUILD-NX repository. Lane PRs target Forge.-9, never main.',
    synthetic: ['history before 934bb56', 'languages', 'topics', 'issues', 'runs', 'contents', 'open pull titles'],
  }),
  repo({
    owner: USER_LOGIN,
    name: 'KRATT-PRIME',
    description: 'Fork of the organisation KRATT-PRIME repository',
    defaultBranch: 'main',
    fork: true,
    parent: `${ORG_LOGIN}/KRATT-PRIME`,
    language: 'TypeScript',
    branches: [{ name: 'main', head: null, protected: false }],
    headDate: '2026-11-29T03:44:00Z',
    workflows: ['ci.yml'],
    notes: 'Out of wave; do not target.',
    synthetic: ['head sha', 'history', 'languages', 'topics', 'issues', 'pulls', 'runs', 'contents'],
  }),
  repo({
    owner: USER_LOGIN,
    name: 'Frame-3.9-Main-Hub',
    description: 'Frame 3.9 main hub',
    defaultBranch: 'main',
    language: null,
    branches: [{ name: 'main', head: '9ed05c9697db8b1d8abeabedfa4df617c4060cb6', protected: false }],
    headDate: '2026-11-01T10:00:00Z',
    historyLength: 1,
    workflows: [],
    notes: 'Initial commit only. Recorded in catalog; no lane this wave.',
    synthetic: ['head date', 'contents'],
  }),
  repo({
    owner: USER_LOGIN,
    name: 'forbidden-ai-setup',
    description: null,
    defaultBranch: 'main',
    language: null,
    branches: [{ name: 'main', head: null, protected: false }],
    headDate: '2026-09-01T09:00:00Z',
    historyLength: 2,
    workflows: [],
    notes: 'Out of wave.',
    synthetic: ['head sha', 'head date', 'history', 'contents'],
  }),
  repo({
    owner: USER_LOGIN,
    name: 'jubilant-space-meme',
    description: null,
    defaultBranch: 'main',
    language: null,
    branches: [],
    empty: true,
    workflows: [],
    notes: 'Empty repository: commit endpoints answer 409.',
    synthetic: [],
  }),
  repo({
    owner: ORG_LOGIN,
    name: 'STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-',
    description: 'STEEL official application',
    defaultBranch: 'main',
    language: 'TypeScript',
    branches: [{ name: 'main', head: '1da5fd84d9ebb0a796326e3453d052ca73bc7650', protected: true }],
    headDate: '2026-11-11T23:33:00Z',
    headPull: 89,
    workflows: ['ci.yml', 'codeql.yml'],
    synthetic: ['history', 'languages', 'topics', 'issues', 'pulls', 'runs', 'contents'],
  }),
  repo({
    owner: ORG_LOGIN,
    name: 'STEEL-AURA-ULTIMA',
    description: 'STEEL AURA ULTIMA monorepo',
    defaultBranch: 'main',
    language: 'TypeScript',
    branches: [{ name: 'main', head: '4a43a646b09febdda31808c5ead0efa6f4ae5939', protected: true }],
    headDate: '2026-10-05T11:19:00Z',
    headPull: 34,
    workflows: ['ci.yml', 'codeql.yml'],
    synthetic: ['history', 'languages', 'topics', 'issues', 'pulls', 'runs', 'contents'],
  }),
  repo({
    owner: ORG_LOGIN,
    name: 'APEX-OFFER-DESK',
    description: 'APEX offer desk product site',
    defaultBranch: 'main',
    language: 'TypeScript',
    branches: [{ name: 'main', head: '366236350151be2c96600e4114db7d26e8de8cf2', protected: true }],
    headDate: '2026-10-03T21:19:00Z',
    headPull: 2,
    workflows: ['ci.yml'],
    synthetic: ['history', 'languages', 'topics', 'issues', 'pulls', 'runs', 'contents'],
  }),
  repo({
    owner: ORG_LOGIN,
    name: 'KRATT-PRIME',
    description: 'KRATT-PRIME',
    defaultBranch: 'main',
    language: 'TypeScript',
    branches: [{ name: 'main', head: null, protected: true }],
    headDate: '2026-11-28T12:00:00Z',
    workflows: ['ci.yml'],
    notes: 'Do not target this wave.',
    synthetic: ['head sha', 'head date', 'history', 'languages', 'topics', 'issues', 'pulls', 'runs', 'contents'],
  }),
  repo({
    owner: ORG_LOGIN,
    name: 'main',
    description: null,
    defaultBranch: 'main',
    language: null,
    branches: [{ name: 'main', head: null, protected: false }],
    headDate: '2026-08-15T08:00:00Z',
    workflows: [],
    synthetic: ['head sha', 'head date', 'history', 'contents'],
  }),
  repo({
    owner: ORG_LOGIN,
    name: 'ETHER.-NET9',
    description: null,
    defaultBranch: 'main',
    language: 'TypeScript',
    branches: [{ name: 'main', head: null, protected: false }],
    headDate: '2026-09-20T08:00:00Z',
    workflows: ['ci.yml'],
    synthetic: ['head sha', 'head date', 'history', 'languages', 'topics', 'issues', 'pulls', 'runs', 'contents'],
  }),
  repo({
    owner: ORG_LOGIN,
    name: 'AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm',
    description: 'AURA visualizer programme',
    defaultBranch: 'main',
    language: 'TypeScript',
    branches: [{ name: 'main', head: null, protected: false }],
    headDate: '2026-09-10T08:00:00Z',
    workflows: ['ci.yml'],
    synthetic: ['head sha', 'head date', 'history', 'languages', 'topics', 'issues', 'pulls', 'runs', 'contents'],
  }),
  repo({
    owner: ORG_LOGIN,
    name: 'RIPPLE-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-wake-canvas',
    description: 'RIPPLE wake canvas',
    defaultBranch: 'main',
    language: 'TypeScript',
    branches: [{ name: 'main', head: null, protected: false }],
    headDate: '2026-09-05T08:00:00Z',
    workflows: ['ci.yml'],
    synthetic: ['head sha', 'head date', 'history', 'languages', 'topics', 'issues', 'pulls', 'runs', 'contents'],
  }),
])

/** Normalises a catalog entry; exported so tests can add private fixtures. */
export function repo(def) {
  return Object.freeze({
    fork: false,
    parent: null,
    private: false,
    archived: false,
    empty: false,
    historyLength: null,
    workBranch: null,
    openPulls: [],
    headPull: null,
    notes: null,
    ...def,
    branches: Object.freeze((def.branches ?? []).map((b) => Object.freeze({ ...b }))),
    workflows: Object.freeze([...(def.workflows ?? [])]),
    synthetic: Object.freeze([...(def.synthetic ?? [])]),
  })
}

/** Looks up a catalog entry case-insensitively, as GitHub does. */
export function findCatalogRepo(owner, name, list = REPOSITORIES) {
  if (typeof owner !== 'string' || typeof name !== 'string') return null
  const o = owner.toLowerCase()
  const n = name.toLowerCase()
  return list.find((r) => r.owner.toLowerCase() === o && r.name.toLowerCase() === n) ?? null
}

export function findAccount(login, list = ACCOUNTS) {
  if (typeof login !== 'string') return null
  const l = login.toLowerCase()
  return list.find((a) => a.login.toLowerCase() === l) ?? null
}
