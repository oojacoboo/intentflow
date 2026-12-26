import { userInfo } from 'node:os'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createMcp } from './mcp.test-d.ts'
import { createBookingRegistry } from './registry.test-d.ts'

// Whoever started the process is the user. Write nothing to stdout, it carries the protocol
serveStdio(
  createMcp({
    registry: createBookingRegistry(process.env.API_TOKEN ?? ''),
    resolveSession: () => ({ userId: userInfo().username }),
  }),
)
