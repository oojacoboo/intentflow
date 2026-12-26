import react from '@vitejs/plugin-react'
import { defaultClientConditions, defineConfig } from 'vite'

const { env } = process
const target = env['AGENT_URL'] ?? 'http://127.0.0.1:4101'

const listen = {
  host: '0.0.0.0',
  port: Number(env['PORT'] ?? 4100),
  strictPort: true,
  // The browser asks its own origin, so the server needs no CORS
  proxy: {
    '/api/': { target },
    // The whole path, as a prefix would also take the module agent.ts from the dev server
    '^/agent$': { target },
    '^/health$': { target },
  },
}

export default defineConfig(({ command }) => ({
  root: 'web',
  cacheDir: env['VITE_CACHE_DIR'],
  plugins: [react()],
  resolve: {
    // The dev server reads workspace packages from source; a build uses what they publish, unless a
    // caller that has not built them says otherwise
    conditions: [
      ...(command === 'serve' || env['BUILD_FROM_SOURCE'] ? ['@intentflow/source'] : []),
      ...defaultClientConditions,
    ],
  },
  server: listen,
  preview: listen,
  build: { outDir: '../dist/web', emptyOutDir: true },
}))
