/** Golden fixtures for catalog-record.json, from the BUILD-NX survey (2026-11-29). */
import { DEPLOY, FORGE_BASE_SHA, FRAME9_MAIN_SHA, SITE, TEAM_ID } from './constants.mjs'

export const frame9 = Object.freeze({
  kind: 'repo',
  owner: 'antonioportfelli-boop',
  name: 'FRAME.9',
  defaultBranch: 'main',
  workBranch: 'Forge.-9',
  headSha: FORGE_BASE_SHA,
  target: true,
  notes: 'Inherited invalid package.json on Forge.-9',
})

const site = { kind: 'site', name: 'kratt-fabric', siteId: SITE.krattFabric, primaryUrl: 'http://kratt-fabric.netlify.app', deployId: DEPLOY.krattFabric, state: 'ready', sso: false, teamId: TEAM_ID }
const model = { kind: 'model', id: 'gpt-4o-mini', provider: 'openai', mock: true, maxTokens: 256 }

export default Object.freeze({
  schema: 'catalog-record',
  valid: [
    { name: 'FRAME.9 targets Forge.-9', value: frame9 },
    { name: 'FRAME.9 main recorded, not targeted', value: { ...frame9, workBranch: 'main', headSha: FRAME9_MAIN_SHA, target: false } },
    { name: 'STEEL org repo', value: { kind: 'repo', owner: '3XTRINITY-CORPORATION-AND-SOFTWARE', name: 'STEEL-AURA-ULTIMA', defaultBranch: 'main', workBranch: 'main', headSha: '4a43a646b09febdda31808c5ead0efa6f4ae5939', target: true } },
    { name: 'KRATT-PRIME fork recorded as non-target', value: { kind: 'repo', owner: 'antonioportfelli-boop', name: 'KRATT-PRIME', defaultBranch: 'main', workBranch: 'main', headSha: null, target: false } },
    { name: 'kratt-fabric site', value: site },
    { name: 'architect site with SSO', value: { ...site, name: 'architect-3xtrinity', siteId: SITE.architect, primaryUrl: 'http://architect-3xtrinity.netlify.app', deployId: DEPLOY.architect, sso: true } },
    { name: 'mock model', value: model },
  ],
  invalid: [
    { name: 'FRAME.9 targeting main', value: { ...frame9, workBranch: 'main' }, codes: ['one_of_none'] },
    { name: 'KRATT-PRIME targeted', value: { kind: 'repo', owner: '3XTRINITY-CORPORATION-AND-SOFTWARE', name: 'KRATT-PRIME', defaultBranch: 'main', workBranch: 'main', target: true }, codes: ['one_of_none'] },
    { name: 'unknown owner', value: { ...frame9, owner: 'someone-else' }, codes: ['one_of_none'] },
    { name: 'unknown kind', value: { ...model, kind: 'dataset' }, codes: ['one_of_none'] },
    { name: 'model claims live', value: { ...model, mock: false }, codes: ['one_of_none'] },
    { name: 'site with bad deploy id', value: { ...site, deployId: 'zzz' }, codes: ['one_of_none'] },
    { name: 'repo with extra key', value: { ...frame9, token: 'x' }, codes: ['one_of_none'] },
  ],
})

export const catalogAnchors = Object.freeze([
  { schema: 'catalog-record#catalog', value: { apiVersion: 'nx-integration/v1', surveyedAt: '2026-11-29T06:15:00+02:00', records: [frame9, site, model] }, valid: true },
  { schema: 'catalog-record#catalog', value: { apiVersion: 'nx-integration/v1', records: [frame9, frame9] }, valid: false, codes: ['items_not_unique'] },
  { schema: 'catalog-record#catalog', value: { apiVersion: 'nx-integration/v2', records: [] }, valid: false, codes: ['const_mismatch'] },
])
