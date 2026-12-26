import {
  hostHeaderValidationResponse,
  localhostAllowedHostnames,
  localhostAllowedOrigins,
  originValidationResponse,
} from '@modelcontextprotocol/server'
import type { MiddlewareHandler } from 'hono'

/** What the containers of the shop call it */
const containerName = 'server'

/**
 * Refuses what does not come from this computer
 *
 * Nobody signs in here, and a message can cost the developer money, so a website that the visitor has
 * open must not get through.
 */
export const localOnly: MiddlewareHandler = async (context, next) => {
  const request = context.req.raw
  const refusal =
    hostHeaderValidationResponse(request, [...localhostAllowedHostnames(), containerName]) ??
    originValidationResponse(request, localhostAllowedOrigins())
  return refusal ?? next()
}
