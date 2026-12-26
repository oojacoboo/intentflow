import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts', 'src/testing.ts'],
  platform: 'neutral',
  target: 'es2023',
  dts: true,
  sourcemap: true,
  deps: { onlyBundle: [] },
  publint: { level: 'warning' },
  failOnWarn: true,
  // The directive does survive bundling; Rolldown only warns that it might not
  suppressWarnings: /module level directive "use client"/,
})
