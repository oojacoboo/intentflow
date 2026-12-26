import { describe, expect, test } from 'vitest'
import { checkPermissions } from './index.ts'

const allowed = { allowed: true }
const denied = { allowed: false, code: 'PERMISSION_DENIED' }

describe('checkPermissions', () => {
  test('allows anyone when the Flow asks for nothing', () => {
    expect(checkPermissions(undefined, {})).toEqual(allowed)
    expect(checkPermissions({}, {})).toEqual(allowed)
    expect(checkPermissions({ roles: [], scopes: [], features: [] }, {})).toEqual(allowed)
    expect(checkPermissions({ auth: 'anonymous' }, {})).toEqual(allowed)
    expect(checkPermissions({ auth: 'anonymous' }, { userId: 'user-1' })).toEqual(allowed)
  })

  test('asks for a signed-in user', () => {
    expect(checkPermissions({ auth: 'authenticated' }, { userId: 'user-1' })).toEqual(allowed)
    expect(checkPermissions({ auth: 'authenticated', roles: ['admin'] }, {})).toMatchObject({
      allowed: false,
      code: 'AUTH_REQUIRED',
    })
  })

  test('asks for any one of the roles', () => {
    const permissions = { roles: ['manager', 'admin'] }
    expect(checkPermissions(permissions, { roles: ['customer', 'admin'] })).toEqual(allowed)
    expect(checkPermissions(permissions, { roles: ['customer'] })).toEqual({
      ...denied,
      reason: 'Requires one of the roles: manager, admin',
    })
    expect(checkPermissions(permissions, {})).toMatchObject(denied)
  })

  test.each(['scopes', 'features'] as const)('asks for all of the %s', (rule) => {
    const permissions = { [rule]: ['read', 'write'] }
    expect(checkPermissions(permissions, { [rule]: ['write', 'read', 'more'] })).toEqual(allowed)
    expect(checkPermissions(permissions, { [rule]: ['read'] })).toEqual({
      ...denied,
      reason: `Missing ${rule}: write`,
    })
    expect(checkPermissions(permissions, {})).toMatchObject(denied)
  })

  test.each([
    ['roles', 'admin', 'nonadmin'],
    ['scopes', 'orders:read', 'orders:readonly'],
    ['features', 'beta', 'beta'],
  ])('takes %s that are not a list as holding nothing', (rule, required, held) => {
    const session = JSON.parse(JSON.stringify({ [rule]: held }))
    expect(checkPermissions({ [rule]: [required] }, session)).toMatchObject(denied)
    expect(checkPermissions({ [rule]: [required] }, { [rule]: null })).toMatchObject(denied)
  })

  test('asks for every kind of rule at once', () => {
    const permissions = { roles: ['admin'], scopes: ['write'], features: ['beta'] }
    const session = { roles: ['admin'], scopes: ['write'], features: ['beta'] }
    expect(checkPermissions(permissions, session)).toEqual(allowed)
    expect(checkPermissions(permissions, { ...session, features: [] })).toMatchObject(denied)
  })
})
