import { userInfo } from 'node:os'
import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createMcp } from './mcp.test-d.ts'

// Whoever started the process is the user. Write nothing to stdout, it carries the protocol
serveStdio(createMcp(() => ({ userId: userInfo().username })))
