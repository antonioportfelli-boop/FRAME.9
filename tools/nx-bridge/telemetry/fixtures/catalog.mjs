/** Public catalog fixtures. These are identifiers, not secrets. */
export const REPO_FIXTURES = Object.freeze([
  Object.freeze({ repo: 'antonioportfelli-boop/FRAME.9', label: 'frame9', base: 'Forge.-9' }),
  Object.freeze({ repo: 'antonioportfelli-boop/KRATT-PRIME', label: 'kratt_prime_fork', base: 'main' }),
  Object.freeze({
    repo: '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-3XTRINITY-CORPORATION-OFFICIAL-APP-',
    label: 'steel',
    base: 'main',
  }),
  Object.freeze({ repo: '3XTRINITY-CORPORATION-AND-SOFTWARE/STEEL-AURA-ULTIMA', label: 'aura_ultima', base: 'main' }),
  Object.freeze({ repo: '3XTRINITY-CORPORATION-AND-SOFTWARE/APEX-OFFER-DESK', label: 'apex', base: 'main' }),
])

export const SITE_FIXTURES = Object.freeze([
  Object.freeze({
    name: 'kratt-fabric',
    siteId: '1082c1a5-9e71-43ca-a70d-cf4c1c30c942',
    label: 'kratt_fabric',
    primaryUrl: 'http://kratt-fabric.netlify.app',
    deployId: '6b09b607805084bf9ffa1a49',
    sso: false,
  }),
  Object.freeze({
    name: 'architect-3xtrinity',
    siteId: '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5',
    label: 'architect_3xtrinity',
    primaryUrl: 'http://architect-3xtrinity.netlify.app',
    deployId: '6acaf6dbb69e967e39629c62',
    sso: true,
  }),
  Object.freeze({
    name: 'apex-offer-desk',
    siteId: 'f07f0144-9ba2-40b2-a151-840932c4142f',
    label: 'apex_offer_desk',
    primaryUrl: 'http://apex-offer-desk.netlify.app',
    deployId: '6ab86a657189d8ae2f4df66f',
    sso: false,
  }),
])

export const MODEL_FIXTURES = Object.freeze(['gpt-4.1', 'gpt-4o', 'gpt-4o-mini', 'o4-mini'])

export const OWNER_FIXTURES = Object.freeze(['antonioportfelli-boop', '3XTRINITY-CORPORATION-AND-SOFTWARE'])
