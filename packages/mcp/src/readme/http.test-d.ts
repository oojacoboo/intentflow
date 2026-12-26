import { createServer } from 'node:http'
import { toNodeHandler } from '@modelcontextprotocol/node'
import {
  createMcpHandler,
  OAuthError,
  OAuthErrorCode,
  requireBearerAuth,
} from '@modelcontextprotocol/server'
import { createMcp } from './mcp.test-d.ts'

const mcp = createMcpHandler(
  createMcp(({ authInfo }) => {
    const userId = authInfo?.extra?.userId
    return typeof userId === 'string' ? { userId } : {}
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
      return { token, clientId: 'demo', scopes: [], expiresAt, extra: { userId: 'ada' } }
    },
  },
})

async function fetch(request: Request): Promise<Response> {
  const authInfo = await authenticate(request)
  return authInfo instanceof Response ? authInfo : mcp.fetch(request, { authInfo })
}

const handle = toNodeHandler({ fetch })
createServer((request, response) => void handle(request, response)).listen(4102)
