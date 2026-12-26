import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts', 'src/index.native.ts'],
  platform: 'neutral',
  target: 'es2023',
  // One file for each module, so "use client" covers only the components that need it
  unbundle: true,
  // Both entries have the types of the web one; src/entries.test-d.ts checks that they do
  dts: { entry: 'src/index.ts' },
  sourcemap: true,
  deps: { onlyBundle: [] },
  publint: { level: 'warning' },
  failOnWarn: true,
  // The directive does survive bundling; Rolldown only warns that it might not
  suppressWarnings: /module level directive "use client"/,
})
