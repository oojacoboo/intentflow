import { FlowDefinitionError } from './errors.ts'

/** Who may use a Flow. A rule that is absent or empty asks for nothing */
export interface FlowPermissions {
  auth?: 'anonymous' | 'authenticated'
  /** The session needs any one of these */
  roles?: string[]
  /** The session needs all of these */
  scopes?: string[]
  /** The session needs all of these */
  features?: string[]
}

/**
 * The user, as the application knows them
 *
 * It decides which Flows are offered. It hides and protects nothing in a page, so the API checks again.
 */
export interface Session {
  userId?: string
  roles?: string[]
  scopes?: string[]
  features?: string[]
  [key: string]: unknown
}

export type PermissionCheck =
  | { allowed: true }
  | { allowed: false; code: 'AUTH_REQUIRED' | 'PERMISSION_DENIED'; reason: string }

export function checkPermissions(
  permissions: FlowPermissions | undefined,
  session: Session,
): PermissionCheck {
  if (!permissions) return { allowed: true }

  if (permissions.auth === 'authenticated' && !session.userId) {
    return { allowed: false, code: 'AUTH_REQUIRED', reason: 'Requires a signed-in user' }
  }

  const { roles = [] } = permissions
  const heldRoles = listed(session.roles)
  if (roles.length > 0 && !roles.some((role) => heldRoles.includes(role))) {
    return denied(`Requires one of the roles: ${roles.join(', ')}`)
  }

  const missingScopes = missing(permissions.scopes, session.scopes)
  if (missingScopes.length > 0) return denied(`Missing scopes: ${missingScopes.join(', ')}`)

  const missingFeatures = missing(permissions.features, session.features)
  if (missingFeatures.length > 0) return denied(`Missing features: ${missingFeatures.join(', ')}`)

  return { allowed: true }
}

const lists = ['roles', 'scopes', 'features'] as const

/**
 * Copies permissions; throws a FlowDefinitionError for a rule that would ask for nothing because it is misspelt
 *
 * `intentId` is empty for permissions that belong to no single Flow.
 */
export function parsePermissions(
  permissions: FlowPermissions,
  intentId: string,
  field = 'permissions',
): FlowPermissions {
  const refuse = (path: string, reason: string): never => {
    throw new FlowDefinitionError(intentId, path, reason)
  }
  if (typeof permissions !== 'object' || permissions === null) refuse(field, 'must be an object')
  const { auth } = permissions
  if (auth !== undefined && auth !== 'anonymous' && auth !== 'authenticated') {
    refuse(`${field}.auth`, 'must be "anonymous" or "authenticated"')
  }
  const copy = { ...permissions }
  for (const rule of Object.keys(copy)) {
    if (rule !== 'auth' && !lists.some((list) => list === rule)) {
      refuse(`${field}.${rule}`, `is not a rule; there are auth, ${lists.join(', ')}`)
    }
  }
  for (const rule of lists) {
    const names: unknown = permissions[rule]
    if (names === undefined) continue
    if (!Array.isArray(names) || names.some((name) => typeof name !== 'string')) {
      refuse(`${field}.${rule}`, 'must be a list of names')
    }
    copy[rule] = Object.freeze([...(names as string[])]) as string[]
  }
  return Object.freeze(copy)
}

function missing(required: string[] = [], held?: string[]): string[] {
  const heldNames = listed(held)
  return required.filter((name) => !heldNames.includes(name))
}

/** A token's `scope` claim is one string, in which `includes` would match part of a name */
function listed(held: unknown): unknown[] {
  return Array.isArray(held) ? held : []
}

function denied(reason: string): PermissionCheck {
  return { allowed: false, code: 'PERMISSION_DENIED', reason }
}
