/**
 * Public entry point for the nx-bridge catalog lane (BUILD-NX L09).
 * apiVersion nx-integration/v1, operational=false.
 */
export { createCatalogService, DENIED_METHODS } from './src/catalog.mjs'
export * from './src/reason-codes.mjs'
export * from './src/validate.mjs'
export * from './src/records.mjs'
export * from './src/catalog-state.mjs'
export * from './src/policy.mjs'
export * from './src/bindings.mjs'
export * from './src/integrity.mjs'
export * from './src/snapshot.mjs'
export * from './src/query.mjs'
export * from './src/diff.mjs'
export * from './src/export.mjs'
export * from './src/models.mjs'
export * from './src/refresh.mjs'
export * from './src/webhooks.mjs'
export { SURVEY_SNAPSHOT, SURVEYED_AT, PERSONAL_OWNER, ORG_OWNER, NETLIFY_TEAM_ID } from './fixtures/survey-2026-11-29.mjs'
export { NX_API_VERSION } from './_common/integration-api.mjs'
