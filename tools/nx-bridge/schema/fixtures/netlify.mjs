/** Golden fixtures for netlify-project.json and netlify-deploy.json. Surveyed sites are fixtures, not live targets. */
import { DEPLOY, FORGE_BASE_SHA, SITE, TEAM_ID } from './constants.mjs'

const project = {
  id: SITE.krattFabric,
  site_id: SITE.krattFabric,
  name: 'kratt-fabric',
  url: 'http://kratt-fabric.netlify.app',
  ssl_url: 'https://kratt-fabric.netlify.app',
  admin_url: 'https://app.netlify.com/projects/kratt-fabric',
  custom_domain: null,
  state: 'current',
  account_id: TEAM_ID,
  current_deploy_id: DEPLOY.krattFabric,
  sso: false,
  created_at: '2026-10-01T10:00:00.000Z',
  updated_at: '2026-11-29T04:00:00.000Z',
}
const p = (patch) => ({ ...project, ...patch })

const deploy = {
  id: DEPLOY.krattFabric,
  site_id: SITE.krattFabric,
  state: 'ready',
  context: 'production',
  name: 'kratt-fabric',
  deploy_ssl_url: 'https://6b09b607805084bf9ffa1a49--kratt-fabric.netlify.app',
  commit_ref: FORGE_BASE_SHA,
  branch: 'main',
  created_at: '2026-11-28T10:00:00.000Z',
  published_at: '2026-11-28T10:02:00.000Z',
  error_message: null,
}
const d = (patch) => ({ ...deploy, ...patch })

export const netlifyProject = Object.freeze({
  schema: 'netlify-project',
  valid: [
    { name: 'kratt-fabric', value: project },
    {
      name: 'architect-3xtrinity with SSO',
      value: p({ id: SITE.architect, site_id: SITE.architect, name: 'architect-3xtrinity', url: 'http://architect-3xtrinity.netlify.app', ssl_url: 'https://architect-3xtrinity.netlify.app', current_deploy_id: DEPLOY.architect, sso: true }),
    },
    { name: 'apex-offer-desk minimal', value: { id: SITE.apexOfferDesk, name: 'apex-offer-desk', url: 'http://apex-offer-desk.netlify.app' } },
    { name: 'custom domain and nested published deploy', value: p({ custom_domain: 'kratt.example.org', published_deploy: deploy }) },
    { name: 'unknown extra metadata is tolerated', value: p({ plan: 'nf_team_dev' }) },
  ],
  invalid: [
    { name: 'owner email not dropped', value: p({ email: 'someone@example.org' }), codes: ['false_schema'] },
    { name: 'owner_email not dropped', value: p({ owner_email: 'x' }), codes: ['false_schema'] },
    { name: 'build env leaked', value: p({ build_settings: { env: { SOME_VAR: 'x' } } }), codes: ['false_schema'] },
    { name: 'site id not uuid', value: p({ id: 'kratt-fabric' }), codes: ['format_invalid'] },
    { name: 'site name upper-case', value: p({ name: 'Kratt-Fabric' }), codes: ['pattern_mismatch'] },
    { name: 'site name trailing dash', value: p({ name: 'kratt-' }), codes: ['pattern_mismatch'] },
    { name: 'url not http(s)', value: p({ url: 'ftp://kratt-fabric.netlify.app' }), codes: ['pattern_mismatch'] },
    { name: 'url with whitespace', value: p({ url: 'http://kratt fabric.netlify.app' }), codes: ['format_invalid'] },
    { name: 'deploy id wrong length', value: p({ current_deploy_id: '6b09b607' }), codes: ['format_invalid'] },
    { name: 'bad custom domain', value: p({ custom_domain: '-bad-.example' }), codes: ['any_of_none'] },
    { name: 'missing url', value: (({ url: _url, ...rest }) => rest)(project), codes: ['required_missing'] },
    { name: 'unknown state', value: p({ state: 'deploying' }), codes: ['enum_mismatch'] },
  ],
})

export const netlifyDeploy = Object.freeze({
  schema: 'netlify-deploy',
  valid: [
    { name: 'ready production deploy', value: deploy },
    {
      name: 'deploy preview for PR 12',
      value: d({ context: 'deploy-preview', review_id: 12, review_url: 'https://github.com/antonioportfelli-boop/FRAME.9/pull/12', published_at: null, branch: 'feat/nx-bridge-schema' }),
    },
    { name: 'building branch deploy', value: d({ context: 'branch-deploy', state: 'building', published_at: null }) },
    { name: 'errored deploy with message', value: d({ state: 'error', error_message: 'Build script returned non-zero exit code: 2' }) },
    { name: 'minimal metadata', value: { id: DEPLOY.apexOfferDesk, site_id: SITE.apexOfferDesk, state: 'ready', context: 'branch' } },
  ],
  invalid: [
    { name: 'ready production without published_at', value: d({ published_at: null }), codes: ['type_mismatch'] },
    { name: 'deploy preview without review id', value: d({ context: 'deploy-preview' }), codes: ['required_missing'] },
    { name: 'error message on ready deploy', value: d({ error_message: 'oops' }), codes: ['const_mismatch'] },
    { name: 'unknown state', value: d({ state: 'published' }), codes: ['enum_mismatch'] },
    { name: 'unknown context', value: d({ context: 'staging' }), codes: ['enum_mismatch'] },
    { name: 'short commit ref', value: d({ commit_ref: 'abc1234' }), codes: ['any_of_none'] },
    { name: 'file list leaked', value: d({ files: ['index.html'] }), codes: ['false_schema'] },
    { name: 'user email leaked', value: d({ user_email: 'x@example.org' }), codes: ['false_schema'] },
    { name: 'review id zero', value: d({ context: 'deploy-preview', review_id: 0 }), codes: ['any_of_none'] },
  ],
})

export const netlifyAnchors = Object.freeze([
  {
    schema: 'netlify-deploy#previewMeta',
    value: { siteId: SITE.krattFabric, deployId: DEPLOY.krattFabric, state: 'ready', context: 'deploy-preview', previewUrl: 'https://deploy-preview-12--kratt-fabric.netlify.app', publishedAt: null, commitRef: null },
    valid: true,
  },
  { schema: 'netlify-deploy#previewMeta', value: { siteId: SITE.krattFabric, deployId: DEPLOY.krattFabric, state: 'ready', context: 'deploy-preview' }, valid: false, codes: ['required_missing'] },
  { schema: 'netlify-project#deniedOperation', value: 'rollback', valid: true },
  { schema: 'netlify-project#transportRequest', value: { operation: 'get-project', params: { siteId: SITE.architect }, headers: { Accept: 'application/json' }, timeoutMs: 10000 }, valid: true },
  { schema: 'netlify-project#transportRequest', value: { operation: 'get-deploy-for-site', params: { siteId: SITE.architect }, headers: { Accept: 'application/json' }, timeoutMs: 10000 }, valid: false, codes: ['required_missing'] },
  { schema: 'netlify-project#transportRequest', value: { operation: 'create-deploy', params: {}, headers: { Accept: 'application/json' }, timeoutMs: 10000 }, valid: false, codes: ['enum_mismatch'] },
])
