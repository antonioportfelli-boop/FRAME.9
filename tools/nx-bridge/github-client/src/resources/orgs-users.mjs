/**
 * `orgs` and `users` namespaces.
 */

import { defineEndpoint } from '../endpoints.mjs'
import { vOwner } from '../validate.mjs'

export const ORGS_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'orgs.get',
    route: '/orgs/{org}',
    path: { org: vOwner },
    summary: 'Organisation profile (`GET /orgs/{org}`).',
  }),
  defineEndpoint({
    name: 'orgs.listForUser',
    route: '/users/{username}/orgs',
    path: { username: vOwner },
    paginated: true,
    summary: 'Public organisation memberships of a user (`GET /users/{username}/orgs`).',
  }),
  defineEndpoint({
    name: 'orgs.listForAuthenticatedUser',
    route: '/user/orgs',
    path: {},
    paginated: true,
    requiresAuth: true,
    summary: 'Organisations of the authenticated identity (`GET /user/orgs`). Requires a token.',
  }),
  defineEndpoint({
    name: 'orgs.listPublicMembers',
    route: '/orgs/{org}/public_members',
    path: { org: vOwner },
    paginated: true,
    summary: 'Publicly visible members of an organisation (`GET /orgs/{org}/public_members`).',
  }),
])

export const USERS_ENDPOINTS = Object.freeze([
  defineEndpoint({
    name: 'users.getAuthenticated',
    route: '/user',
    path: {},
    requiresAuth: true,
    summary: 'Profile of the authenticated identity (`GET /user`). Requires a token.',
  }),
  defineEndpoint({
    name: 'users.getByUsername',
    route: '/users/{username}',
    path: { username: vOwner },
    summary: 'Public profile of a user or organisation account (`GET /users/{username}`).',
  }),
])
