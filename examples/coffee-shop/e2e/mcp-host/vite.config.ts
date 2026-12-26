import { defineConfig } from 'vite'

const { env } = process

/** Serves the host, and the MCP server under /mcp of the same origin */
export default defineConfig({
  root: import.meta.dirname,
  build: { outDir: '../../dist/e2e-mcp-host', emptyOutDir: true },
  preview: {
    host: '127.0.0.1',
    port: Number(env['PORT']),
    strictPort: true,
    proxy: { '/mcp': env['MCP_URL'] ?? 'http://127.0.0.1:4102' },
  },
})
