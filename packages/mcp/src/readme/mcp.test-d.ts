import { readFile } from 'node:fs/promises'
import { createMcpServer, type McpServerOptions } from '@intentflow/mcp'

const html = await readFile(new URL('./dist/view/index.html', import.meta.url), 'utf8')

export const createMcp = (options: Pick<McpServerOptions, 'registry' | 'resolveSession'>) =>
  createMcpServer({
    ...options,
    name: 'coffee-shop',
    version: '1.0.0',
    view: { html },
    // At least 32 random bytes. Leave it out while one process will do
    secret: process.env.MCP_SECRET,
  })
