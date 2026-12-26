import { defaultClientConditions, defaultServerConditions } from 'vite'
import { defineConfig } from 'vitest/config'

const source = '@intentflow/source'
// Vitest hands these to Node, which cannot load what some packages keep for bundlers under `module`
const nodeConditions = defaultServerConditions.filter((condition) => condition !== 'module')

export default defineConfig({
  // Resolve workspace packages to their source, so tests need no build
  resolve: { conditions: [source, ...defaultClientConditions] },
  ssr: { resolve: { conditions: [source, ...nodeConditions] } },
  test: {
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.{ts,tsx}'],
      exclude: ['**/*.test.*', '**/*.test-d.*'],
    },
    // A single file can ask for another environment with a "@vitest-environment jsdom" comment
    projects: [
      {
        test: {
          name: 'core',
          environment: 'node',
          include: ['packages/core/src/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'server',
          environment: 'node',
          include: ['packages/server/src/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'react',
          environment: 'jsdom',
          include: ['packages/react/src/**/*.test.{ts,tsx}'],
          setupFiles: ['vitest.setup.ts'],
        },
      },
      {
        test: {
          name: 'ui',
          // jsdom has no HTMLDialogElement.showModal, which the overlay containers call
          environment: 'happy-dom',
          include: ['packages/ui/src/**/*.test.{ts,tsx}'],
          exclude: ['packages/ui/src/native/**'],
          setupFiles: ['vitest.setup.ts'],
        },
      },
      'packages/ui/vitest.native.config.ts',
      {
        test: {
          name: 'mcp',
          environment: 'node',
          include: ['packages/mcp/src/**/*.test.{ts,tsx}'],
          setupFiles: ['vitest.setup.ts'],
        },
      },
      {
        test: {
          name: 'coffee-shop',
          environment: 'node',
          include: ['examples/coffee-shop/**/*.test.{ts,tsx}'],
          setupFiles: ['vitest.setup.ts'],
        },
      },
      'examples/coffee-shop-native/vitest.config.ts',
      {
        test: {
          name: 'site',
          environment: 'node',
          include: ['site/**/*.test.ts'],
        },
      },
    ],
  },
})
