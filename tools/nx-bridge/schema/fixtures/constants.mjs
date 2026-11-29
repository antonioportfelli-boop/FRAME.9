/** Shared fixture constants. Public identifiers only; nothing here is a secret. */

export const SITE = Object.freeze({
  krattFabric: '1082c1a5-9e71-43ca-a70d-cf4c1c30c942',
  architect: '31e7cbc9-76e4-41c0-bc7b-0c089947e2a5',
  apexOfferDesk: 'f07f0144-9ba2-40b2-a151-840932c4142f',
})

export const DEPLOY = Object.freeze({
  krattFabric: '6b09b607805084bf9ffa1a49',
  architect: '6acaf6dbb69e967e39629c62',
  apexOfferDesk: '6ab86a657189d8ae2f4df66f',
})

export const TEAM_ID = '6aab12175fc98a1f679e1853'
export const FORGE_BASE_SHA = '1ca4dcb99a5823253bb34a09db3c82607c3ce1ed'
export const FRAME9_MAIN_SHA = '058293438757c6df5eb6d4d20c6562f1d318caca'
export const ZERO_DIGEST = '0'.repeat(64)
export const DIGEST_A = 'f12ecabdb26cc41c1b6b3f1910066b1b7db062112128f2cc3f3a9e42e36b2558'
export const DIGEST_B = 'df1acbdf009acf2012464a9dd4562a053b13f4e7cf5ca3d6c8257675fc4b57d9'

/** Test-only HMAC secret injected into verifiers. Not a credential. */
export const FIXTURE_SECRET = 'fixture-secret-not-real'

/** Strings shaped like credentials, used only to prove they are rejected. Synthetic, split so scanners do not match. */
export const SECRET_SHAPES = Object.freeze([
  'sk-' + 'FAKEFAKEFAKEFAKE1234',
  'ghp_' + 'FAKEFAKEFAKEFAKE1234',
  'github_pat_' + 'FAKE_FAKE_FAKE_1234',
  'nfp_' + 'FAKEFAKEFAKEFAKE1234',
  'Bearer ' + 'fake.jwt.value',
])
