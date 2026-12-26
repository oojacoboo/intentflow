import { defineConfig } from 'tsdown'

export default defineConfig({
  entry: ['src/index.ts', 'src/runtime.ts', 'src/a2ui.ts'],
  platform: 'neutral',
  target: 'es2023',
  dts: true,
  sourcemap: true,
  deps: { onlyBundle: [] },
  publint: { level: 'warning' },
  failOnWarn: true,
})
