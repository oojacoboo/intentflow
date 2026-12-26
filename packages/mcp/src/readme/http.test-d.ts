import { createServer } from 'node:http'
import { toNodeHandler } from '@modelcontextprotocol/node'
import {
  createMcpHandler,
  OAuthError,
  OAuthErrorCode,
  requireBearerAuth,
} from '@modelcontextprotocol/server'
import * as z from 'zod'
import { createMcp } from './mcp.test-d.ts'
import { createBookingRegistry } from './registry.test-d.ts'

const userSchema = z.object({ userId: z.string(), apiToken: z.string() })

const mcp = createMcpHandler(
  createMcp({
    registry: ({ authInfo }) => createBookingRegistry(userSchema.parse(authInfo?.extra).apiToken),
    resolveSession: ({ authInfo }) => ({ userId: userSchema.parse(authInfo?.extra).userId }),
  }),
)

const authenticate = requireBearerAuth({
  verifier: {
    async verifyAccessToken(token) {
      // Verify the signature, the audience and the expiry of your own tokens here
      if (token !== process.env.DEMO_TOKEN) {
        throw new OAuthError(OAuthErrorCode.InvalidToken, 'Unknown token')
      }
      const expiresAt = Math.floor(Date.now() / 1000) + 3600
      // A token of your API for this user. Never hand on the one that the host sent
      const extra = { userId: 'ada', apiToken: process.env.API_TOKEN ?? '' }
      return { token, clientId: 'demo', scopes: [], expiresAt, extra }
    },
  },
})

async function fetch(request: Request): Promise<Response> {
  const authInfo = await authenticate(request)
  return authInfo instanceof Response ? authInfo : mcp.fetch(request, { authInfo })
}

const handle = toNodeHandler({ fetch })
createServer((request, response) => void handle(request, response)).listen(4102)
