/**
 * Fixture snapshot from the BUILD-NX survey, 2026-11-29 06:15–06:18
 * Europe/Tallinn (EET, UTC+2). Source: /workspace/command/BUILD-NX-COMMAND.md §1
 * and /workspace/command/build-nx/INTEGRATION-API.md (Netlify table).
 *
 * This is data, not a live scrape. Update it by passing a new snapshot to
 * `catalog.applySnapshot()`; never by calling GitHub or Netlify from tests.
 * No secrets: ids, SHAs and public URLs only. Everything exported is deep-frozen.
 */
import { deepFreeze } from '../src/util.mjs'

export const SURVEYED_AT = '2026-11-29T06:18:00+02:00'
export const PERSONAL_OWNER = 'antonioportfelli-boop'
export const ORG_OWNER = '3XTRINITY-CORPORATION-AND-SOFTWARE'
export const NETLIFY_TEAM_ID = '6aab12175fc98a1f679e1853'

export const SURVEY_REPOS = [
  {
    owner: PERSONAL_OWNER,
    name: 'FRAME.9',
    ownerType: 'user',
    defaultBranch: 'main',
    defaultHeadSha: '058293438757c6df5eb6d4d20c6562f1d318caca',
    workTarget: { branch: 'Forge.-9', sha: '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed' },
    wave: 'in_wave',
    targetPolicy: 'allowed',
    headTime: '2026-11-12T01:36:00+02:00',
    notes: 'Primary. Work base Forge.-9; inherited invalid package.json on Forge.-9; PRs target Forge.-9, never main.',
    tags: ['primary', 'nx-bridge'],
  },
  {
    owner: PERSONAL_OWNER,
    name: 'KRATT-PRIME',
    ownerType: 'user',
    defaultBranch: 'main',
    fork: true,
    parent: `${ORG_OWNER}/KRATT-PRIME`,
    wave: 'out_of_wave',
    targetPolicy: 'do_not_target',
    policyLocked: true,
    headTime: '2026-11-29T05:44:00+02:00',
    notes: 'Fork of the org KRATT-PRIME; 31 open issues/PRs at survey. Do not target this wave.',
    tags: ['fork', 'kratt'],
  },
  {
    owner: PERSONAL_OWNER,
    name: 'Frame-3.9-Main-Hub',
    ownerType: 'user',
    defaultBranch: 'main',
    defaultHeadSha: '9ed05c9697db8b1d8abeabedfa4df617c4060cb6',
    wave: 'catalog_only',
    targetPolicy: 'allowed',
    notes: 'Initial commit only. Recorded in the catalog; no lane this wave.',
    tags: ['hub'],
  },
  {
    owner: PERSONAL_OWNER,
    name: 'forbidden-ai-setup',
    ownerType: 'user',
    defaultBranch: 'main',
    wave: 'out_of_wave',
    targetPolicy: 'allowed',
    notes: 'Nearly empty at survey. Out of wave.',
  },
  {
    owner: PERSONAL_OWNER,
    name: 'jubilant-space-meme',
    ownerType: 'user',
    defaultBranch: 'main',
    wave: 'out_of_wave',
    targetPolicy: 'allowed',
    notes: 'Empty at survey. Out of wave.',
  },
  {
    owner: ORG_OWNER,
    name: 'STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-',
    ownerType: 'org',
    defaultBranch: 'main',
    defaultHeadSha: '1da5fd84d9ebb0a796326e3453d052ca73bc7650',
    workTarget: { branch: 'main', sha: '1da5fd84d9ebb0a796326e3453d052ca73bc7650' },
    wave: 'in_wave',
    targetPolicy: 'allowed',
    headTime: '2026-11-12T01:33:00+02:00',
    notes: 'STEEL org app. Head at PR #89 merge.',
    tags: ['steel'],
  },
  {
    owner: ORG_OWNER,
    name: 'STEEL-AURA-ULTIMA',
    ownerType: 'org',
    defaultBranch: 'main',
    defaultHeadSha: '4a43a646b09febdda31808c5ead0efa6f4ae5939',
    workTarget: { branch: 'main', sha: '4a43a646b09febdda31808c5ead0efa6f4ae5939' },
    wave: 'in_wave',
    targetPolicy: 'allowed',
    headTime: '2026-10-05T14:19:00+03:00',
    notes: 'Head at CodeQL PR #34.',
    tags: ['steel', 'aura'],
  },
  {
    owner: ORG_OWNER,
    name: 'APEX-OFFER-DESK',
    ownerType: 'org',
    defaultBranch: 'main',
    defaultHeadSha: '366236350151be2c96600e4114db7d26e8de8cf2',
    workTarget: { branch: 'main', sha: '366236350151be2c96600e4114db7d26e8de8cf2' },
    wave: 'in_wave',
    targetPolicy: 'allowed',
    headTime: '2026-10-04T00:19:00+03:00',
    notes: 'Head at Node 22 PR #2. Bound to the apex-offer-desk Netlify site (preview metadata only).',
    tags: ['apex', 'product'],
  },
  {
    owner: ORG_OWNER,
    name: 'KRATT-PRIME',
    ownerType: 'org',
    defaultBranch: 'main',
    wave: 'out_of_wave',
    targetPolicy: 'do_not_target',
    policyLocked: true,
    notes: 'Upstream of the personal fork. Do not target this wave.',
    tags: ['kratt'],
  },
  {
    owner: ORG_OWNER,
    name: 'main',
    ownerType: 'org',
    defaultBranch: 'main',
    wave: 'out_of_wave',
    targetPolicy: 'allowed',
    notes: 'Repository literally named "main". Surveyed, not assigned.',
  },
  {
    owner: ORG_OWNER,
    name: 'ETHER.-NET9',
    ownerType: 'org',
    defaultBranch: 'main',
    wave: 'out_of_wave',
    targetPolicy: 'allowed',
    notes: 'Surveyed, not assigned.',
  },
  {
    owner: ORG_OWNER,
    name: 'AURA-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-visualizer-programm',
    ownerType: 'org',
    defaultBranch: 'main',
    wave: 'out_of_wave',
    targetPolicy: 'allowed',
    notes: 'AURA visualizer. Surveyed, not assigned.',
    tags: ['aura'],
  },
  {
    owner: ORG_OWNER,
    name: 'RIPPLE-3XTRINITY-CORPORATION-SOFTWARE-OFFICIAL-wake-canvas',
    ownerType: 'org',
    defaultBranch: 'main',
    wave: 'out_of_wave',
    targetPolicy: 'allowed',
    notes: 'RIPPLE wake canvas. Surveyed, not assigned.',
  },
]

export const SURVEY_SITES = [
  {
    siteId: '1082c1a5-9e71-43ca-a70d-cf4c1c30c942',
    name: 'kratt-fabric',
    teamId: NETLIFY_TEAM_ID,
    primaryUrl: 'http://kratt-fabric.netlify.app',
    currentDeploy: { id: '6b09b607805084bf9ffa1a49', state: 'ready' },
    ssoRequired: false,
    claimed: true,
    role: 'unknown',
  },
  {
    siteId: '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5',
    name: 'architect-3xtrinity',
    teamId: NETLIFY_TEAM_ID,
    primaryUrl: 'http://architect-3xtrinity.netlify.app',
    currentDeploy: { id: '6acaf6dbb69e967e39629c62', state: 'ready' },
    ssoRequired: true,
    claimed: true,
    role: 'unknown',
    notes: 'SSO required on project.',
  },
  {
    siteId: 'f07f0144-9ba2-40b2-a151-840932c4142f',
    name: 'apex-offer-desk',
    teamId: NETLIFY_TEAM_ID,
    primaryUrl: 'http://apex-offer-desk.netlify.app',
    currentDeploy: { id: '6ab86a657189d8ae2f4df66f', state: 'ready' },
    ssoRequired: false,
    claimed: true,
    role: 'product',
    notes: 'Product site.',
    tags: ['apex', 'product'],
  },
]

/**
 * Mock model ids from INTEGRATION-API.md. Tier and capability flags are lane
 * routing metadata for the deterministic mock, not claims about the live API.
 */
export const SURVEY_MODELS = [
  {
    modelId: 'gpt-4.1',
    family: 'gpt-4.1',
    tier: 'flagship',
    capabilities: ['chat', 'tools', 'json_mode'],
    mockMaxTokens: 1024,
  },
  {
    modelId: 'gpt-4o',
    family: 'gpt-4o',
    tier: 'general',
    capabilities: ['chat', 'tools', 'json_mode', 'vision'],
    mockMaxTokens: 1024,
  },
  {
    modelId: 'gpt-4o-mini',
    family: 'gpt-4o',
    tier: 'small',
    capabilities: ['chat', 'tools', 'json_mode'],
    mockMaxTokens: 512,
    notes: 'Kernel mock fallback model.',
  },
  {
    modelId: 'o4-mini',
    family: 'o4',
    tier: 'reasoning',
    capabilities: ['chat', 'tools', 'reasoning'],
    mockMaxTokens: 1024,
  },
]

export const SURVEY_BINDINGS = [
  {
    slug: 'apex-offer-desk-site',
    type: 'repo_site',
    repo: `${ORG_OWNER}/APEX-OFFER-DESK`,
    siteId: 'f07f0144-9ba2-40b2-a151-840932c4142f',
    deployMode: 'preview_only',
    productionBranch: 'main',
    rule: 'APEX-OFFER-DESK <-> apex-offer-desk: deploy-preview metadata only; no auto-deploy.',
    tags: ['apex'],
  },
  {
    slug: 'frame9-no-deploy',
    type: 'repo_site',
    repo: `${PERSONAL_OWNER}/FRAME.9`,
    siteId: null,
    deployMode: 'none',
    rule: 'FRAME.9 has no Netlify deploy target this wave (no auto-deploy).',
  },
  {
    slug: 'frame9-mock-model',
    type: 'repo_model',
    repo: `${PERSONAL_OWNER}/FRAME.9`,
    modelId: 'gpt-4o-mini',
    rule: 'nx-bridge mock completions for FRAME.9 default to the kernel fallback model.',
  },
]

export const SURVEY_SNAPSHOT = deepFreeze({
  format: 'nx-catalog-snapshot/v1',
  snapshotId: 'survey-2026-11-29',
  surveyedAt: SURVEYED_AT,
  source: 'fixture',
  repos: SURVEY_REPOS,
  sites: SURVEY_SITES,
  models: SURVEY_MODELS,
  bindings: SURVEY_BINDINGS,
})
