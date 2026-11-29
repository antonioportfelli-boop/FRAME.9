/**
 * Netlify deploy notification fixtures, using the three sites from the
 * BUILD-NX survey as identifiers only. No tokens; admin/log URLs included as
 * noise that the normaliser must drop.
 */

export const SITES = Object.freeze({
  krattFabric: Object.freeze({ name: 'kratt-fabric', siteId: '1082c1a5-9e71-43ca-a70d-cf4c1c30c942', deployId: '6b09b607805084bf9ffa1a49' }),
  architect: Object.freeze({ name: 'architect-3xtrinity', siteId: '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5', deployId: '6acaf6dbb69e967e39629c62' }),
  apex: Object.freeze({ name: 'apex-offer-desk', siteId: 'f07f0144-9ba2-40b2-a151-840932c4142f', deployId: '6ab86a657189d8ae2f4df66f' }),
})

export function deployPayload({ site = SITES.krattFabric, context = 'deploy-preview', state = 'ready', updatedAt = '2026-11-29T04:30:00.000Z', ...overrides } = {}) {
  const preview = context === 'deploy-preview'
  return {
    id: site.deployId,
    site_id: site.siteId,
    build_id: '6b09b607805084bf9ffa1a50',
    state,
    name: site.name,
    url: `http://${site.name}.netlify.app`,
    ssl_url: `https://${site.name}.netlify.app`,
    admin_url: `https://app.netlify.com/sites/${site.name}`,
    deploy_url: `http://${preview ? 'deploy-preview-52--' : ''}${site.name}.netlify.app`,
    deploy_ssl_url: `https://${preview ? 'deploy-preview-52--' : ''}${site.name}.netlify.app`,
    created_at: '2026-11-29T04:28:00.000Z',
    updated_at: updatedAt,
    published_at: preview ? null : '2026-11-29T04:30:00.000Z',
    user_id: '5f0000000000000000000001',
    error_message: null,
    required: [],
    commit_ref: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    review_id: preview ? 52 : null,
    review_url: preview ? 'https://github.com/antonioportfelli-boop/FRAME.9/pull/52' : null,
    branch: preview ? 'feat/nx-bridge-webhooks' : 'main',
    commit_url: 'https://github.com/antonioportfelli-boop/FRAME.9/commit/a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
    skipped: null,
    locked: null,
    log_access_attributes: { type: 'firebase', url: 'https://example.invalid/logs' },
    title: 'feat(nx-bridge): webhook verifier',
    context,
    framework: 'vite',
    deploy_time: 42,
    ...overrides,
  }
}
