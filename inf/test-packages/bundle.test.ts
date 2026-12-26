import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
import { refuseNodeModules } from './refuse-node-modules.ts'

const kilobytes = (size: number) => `${(size / 1000).toFixed(1)} kB`

test('Vite builds a client from what is published', async (context) => {
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    plugins: [react(), refuseNodeModules],
    build: { write: false },
  })
  assert('output' in result)
  const chunks = result.output.filter((output) => output.type === 'chunk')
  assert.notEqual(chunks.length, 0)

  for (const { fileName, code, moduleIds } of chunks) {
    assert.doesNotMatch(code, /["'`]node:/)
    assert.doesNotMatch(code, /@intentflow\/source/)
    const published = moduleIds.filter((id) => id.includes('@intentflow/'))
    assert.deepEqual(
      published.filter((id) => !/\/@intentflow\/\w+\/dist\//.test(id)),
      [],
    )
    context.diagnostic(
      `${fileName}: ${kilobytes(Buffer.byteLength(code))}, gzip ${kilobytes(gzipSync(code).length)}`,
    )
  }
  const bundled = chunks.flatMap(({ moduleIds }) => moduleIds).join('\n')
  for (const name of ['core', 'react', 'ui']) {
    assert.match(bundled, new RegExp(`/@intentflow/${name}/dist/`))
  }
})

test('a React Native app gets the native entry of @intentflow/ui, whole and without the DOM', async () => {
  const entry = 'native-app'
  const result = await build({
    configFile: false,
    logLevel: 'warn',
    plugins: [
      refuseNodeModules,
      {
        name: entry,
        // Vite makes a path of it
        resolveId: (id) => (id.endsWith(entry) ? id : undefined),
        load: (id) => (id.endsWith(entry) ? "export * from '@intentflow/ui'" : undefined),
      },
    ],
    // As Metro resolves it. React Native itself is not installed here
    resolve: { conditions: ['react-native'] },
    build: {
      write: false,
      minify: false,
      lib: { entry, formats: ['es'], fileName: entry },
      rolldownOptions: { external: ['react-native', /^react(\/|$)/] },
    },
  })
  const [bundle] = Array.isArray(result) ? result : []
  const chunks = bundle?.output.filter((output) => output.type === 'chunk') ?? []
  const modules = chunks.flatMap(({ moduleIds }) => moduleIds)
  assert(modules.some((id) => id.includes('/@intentflow/ui/dist/native/')))
  assert(!modules.some((id) => id.includes('/@intentflow/ui/dist/web/')))

  const [app] = chunks
  assert(app)
  assert(app.imports.includes('react-native'))
  assert(!app.imports.includes('react-dom'))
  for (const name of ['Button', 'FlowContainer', 'Text', 'ThemeProvider']) {
    assert(app.exports.includes(name), `${name} is not exported`)
  }
})
