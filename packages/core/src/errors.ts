import type { FlowErrorPayload, RecoveryAction } from './protocol.ts'

export type ErrorCategory = 'validation' | 'state' | 'permission' | 'external' | 'internal'

interface ErrorTraits {
  category: ErrorCategory
  /** HTTP status for the places that answer outside an event stream */
  status: number
  /** Whether the user can do something about it, unless the thrower says otherwise */
  recoverable: boolean
}

const errorTraits = {
  INVALID_MESSAGE: { category: 'validation', status: 400, recoverable: false },
  INVALID_ENTITIES: { category: 'validation', status: 400, recoverable: true },
  // Props come from the server's own hydrator, so bad ones are a server fault
  INVALID_PROPS: { category: 'validation', status: 500, recoverable: false },
  INVALID_EVENT: { category: 'validation', status: 400, recoverable: false },
  INVALID_PAYLOAD: { category: 'validation', status: 400, recoverable: true },
  INVALID_TRANSITION: { category: 'validation', status: 409, recoverable: true },
  FLOW_NOT_FOUND: { category: 'state', status: 404, recoverable: false },
  INSTANCE_NOT_FOUND: { category: 'state', status: 404, recoverable: false },
  INSTANCE_EXPIRED: { category: 'state', status: 410, recoverable: false },
  STATE_CONFLICT: { category: 'state', status: 409, recoverable: true },
  AUTH_REQUIRED: { category: 'permission', status: 401, recoverable: true },
  PERMISSION_DENIED: { category: 'permission', status: 403, recoverable: false },
  RATE_LIMITED: { category: 'permission', status: 429, recoverable: true },
  HYDRATION_FAILED: { category: 'external', status: 502, recoverable: true },
  MUTATION_FAILED: { category: 'external', status: 502, recoverable: true },
  SERVICE_UNAVAILABLE: { category: 'external', status: 503, recoverable: true },
  INTERNAL_ERROR: { category: 'internal', status: 500, recoverable: true },
  TIMEOUT: { category: 'internal', status: 504, recoverable: true },
} as const satisfies Record<string, ErrorTraits>

export type ErrorCode = keyof typeof errorTraits

export const ERROR_CODES = Object.keys(errorTraits) as ErrorCode[]

export function errorStatus(code: ErrorCode): number {
  return errorTraits[code].status
}

export interface FlowErrorOptions {
  /** Defaults to what the code normally means */
  recoverable?: boolean
  /** Seconds */
  retryAfter?: number
  /** Must be JSON-safe. Only `details.issues` leaves the server outside debug mode */
  details?: Record<string, unknown>
  recovery?: RecoveryAction[]
  instanceId?: string
  eventId?: string
  cause?: unknown
}

/** An expected failure, with a message that is safe to show a user */
export class FlowError extends Error {
  override readonly name = 'FlowError'
  readonly code: ErrorCode
  readonly category: ErrorCategory
  readonly recoverable: boolean
  readonly retryAfter?: number
  readonly details?: Record<string, unknown>
  readonly recovery?: RecoveryAction[]
  readonly instanceId?: string
  readonly eventId?: string

  constructor(code: ErrorCode, message: string, options: FlowErrorOptions = {}) {
    super(message, 'cause' in options ? { cause: options.cause } : undefined)
    this.code = code
    this.category = errorTraits[code].category
    this.recoverable = options.recoverable ?? errorTraits[code].recoverable
    this.retryAfter = options.retryAfter
    this.details = options.details
    this.recovery = options.recovery
    this.instanceId = options.instanceId
    this.eventId = options.eventId
  }

  /** Returns a FlowError as it is; anything else becomes INTERNAL_ERROR with the original as its cause */
  static from(thrown: unknown): FlowError {
    if (thrown instanceof FlowError) return thrown
    return new FlowError('INTERNAL_ERROR', 'Something went wrong. Please try again.', {
      cause: thrown,
    })
  }

  /** The wire form. Details and the cause are included only in debug mode, validation issues always */
  toPayload({ debug = false }: { debug?: boolean } = {}): FlowErrorPayload {
    const payload: FlowErrorPayload = {
      code: this.code,
      category: this.category,
      message: this.message,
      recoverable: this.recoverable,
    }
    const details = this.#publicDetails(debug)
    if (this.instanceId !== undefined) payload.instanceId = this.instanceId
    if (this.eventId !== undefined) payload.eventId = this.eventId
    if (Object.keys(details).length > 0) payload.details = details
    if (this.retryAfter !== undefined) payload.retryAfter = this.retryAfter
    if (this.recovery !== undefined) payload.recovery = this.recovery
    return payload
  }

  #publicDetails(debug: boolean): Record<string, unknown> {
    if (debug) {
      return {
        ...this.details,
        ...(this.cause !== undefined && { cause: describeCause(this.cause) }),
      }
    }
    return this.details && 'issues' in this.details ? { issues: this.details.issues } : {}
  }
}

function describeCause(cause: unknown): string {
  if (cause instanceof Error) return `${cause.name}: ${cause.message}`
  if (typeof cause === 'string') return cause
  try {
    return JSON.stringify(cause) ?? typeof cause
  } catch {
    return typeof cause
  }
}

/** A mistake in a Flow's definition, thrown while the application loads */
export class FlowDefinitionError extends Error {
  override readonly name = 'FlowDefinitionError'
  /** Empty when the mistake is in no single Flow, such as the default permissions of a registry */
  readonly intentId: string
  /** The offending part of the definition, such as `schema/properties/createdAt` */
  readonly path: string

  constructor(intentId: string, path: string, reason: string) {
    super(`${intentId && `Flow "${intentId}": `}${path}: ${reason}`)
    this.intentId = intentId
    this.path = path
  }
}
