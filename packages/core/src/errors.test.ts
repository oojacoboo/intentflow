import { describe, expect, test } from 'vitest'
import {
  ERROR_CODES,
  errorStatus,
  FlowError,
  flowErrorPayloadSchema,
  type ErrorCode,
} from './index.ts'

const expected: Record<ErrorCode, [status: number, category: string]> = {
  INVALID_MESSAGE: [400, 'validation'],
  INVALID_ENTITIES: [400, 'validation'],
  INVALID_PROPS: [500, 'validation'],
  INVALID_EVENT: [400, 'validation'],
  INVALID_PAYLOAD: [400, 'validation'],
  INVALID_TRANSITION: [409, 'validation'],
  FLOW_NOT_FOUND: [404, 'state'],
  INSTANCE_NOT_FOUND: [404, 'state'],
  INSTANCE_EXPIRED: [410, 'state'],
  STATE_CONFLICT: [409, 'state'],
  AUTH_REQUIRED: [401, 'permission'],
  PERMISSION_DENIED: [403, 'permission'],
  RATE_LIMITED: [429, 'permission'],
  HYDRATION_FAILED: [502, 'external'],
  MUTATION_FAILED: [502, 'external'],
  SERVICE_UNAVAILABLE: [503, 'external'],
  INTERNAL_ERROR: [500, 'internal'],
  TIMEOUT: [504, 'internal'],
}

test('every code has a status, a category and a valid payload', () => {
  expect(ERROR_CODES.toSorted()).toEqual(Object.keys(expected).toSorted())
  for (const code of ERROR_CODES) {
    const error = new FlowError(code, 'It failed')
    expect([code, errorStatus(code), error.category]).toEqual([code, ...expected[code]])
    expect(flowErrorPayloadSchema.parse(error.toPayload())).toEqual(error.toPayload())
  }
})

describe('FlowError.from', () => {
  test('returns a FlowError as it is', () => {
    const error = new FlowError('RATE_LIMITED', 'Slow down')
    expect(FlowError.from(error)).toBe(error)
  })

  test.each([new Error('SQL near "password"'), 'text', undefined, { secret: 1 }])(
    'hides anything else behind INTERNAL_ERROR',
    (thrown) => {
      const error = FlowError.from(thrown)
      expect(error).toBeInstanceOf(Error)
      expect(error).toMatchObject({
        code: 'INTERNAL_ERROR',
        message: 'Something went wrong. Please try again.',
      })
      expect(error.cause).toBe(thrown)
      expect(error.toPayload()).not.toHaveProperty('details')
    },
  )
})

describe('toPayload', () => {
  const error = new FlowError('HYDRATION_FAILED', 'The menu is not available', {
    details: { host: 'internal.example', issues: [{ path: 'id', code: 'custom', message: 'No' }] },
    cause: new TypeError('fetch failed'),
    instanceId: 'flow-1',
    eventId: 'event-1',
    retryAfter: 5,
    recovery: [{ type: 'retry', label: 'Try Again' }],
  })

  test('sends only validation issues as details', () => {
    expect(error.toPayload()).toEqual({
      code: 'HYDRATION_FAILED',
      category: 'external',
      message: 'The menu is not available',
      instanceId: 'flow-1',
      eventId: 'event-1',
      details: { issues: [{ path: 'id', code: 'custom', message: 'No' }] },
      recoverable: true,
      retryAfter: 5,
      recovery: [{ type: 'retry', label: 'Try Again' }],
    })
  })

  test('sends all details and the cause in debug mode', () => {
    expect(error.toPayload({ debug: true }).details).toEqual({
      host: 'internal.example',
      issues: [{ path: 'id', code: 'custom', message: 'No' }],
      cause: 'TypeError: fetch failed',
    })
  })

  test.each([
    ['timeout', 'timeout'],
    [{ status: 502 }, '{"status":502}'],
    [5n, 'bigint'],
  ])('describes the cause %s', (cause, description) => {
    const payload = new FlowError('TIMEOUT', 'Too slow', { cause }).toPayload({ debug: true })
    expect(payload.details).toEqual({ cause: description })
  })

  test('lets the thrower decide whether it is recoverable', () => {
    expect(new FlowError('TIMEOUT', 'Too slow', { recoverable: false }).recoverable).toBe(false)
    expect(new FlowError('TIMEOUT', 'Too slow').recoverable).toBe(true)
    expect(new FlowError('PERMISSION_DENIED', 'No').recoverable).toBe(false)
  })
})
