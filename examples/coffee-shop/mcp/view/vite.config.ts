import react from '@vitejs/plugin-react'
import { defaultClientConditions, defineConfig } from 'vite'
import { viteSingleFile } from 'vite-plugin-singlefile'

export default defineConfig({
  root: import.meta.dirname,
  // A host loads this one page and blocks whatever else it asks for
  plugins: [react(), viteSingleFile()],
  resolve: {
    // As in the web app's configuration
    conditions: [
      ...(process.env['BUILD_FROM_SOURCE'] ? ['@intentflow/source'] : []),
      ...defaultClientConditions,
    ],
  },
  build: { outDir: '../../dist/view', emptyOutDir: true },
})
