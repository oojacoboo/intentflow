// @vitest-environment node
import { build } from 'tsdown'
import { expect, test } from 'vitest'
import config from '../tsdown.config.ts'

interface BuiltEntry {
  code: string
  imports: Set<string>
  exports: string[]
}

/** Everything an app loads with an entry of the published package */
async function builtEntries(...entries: string[]): Promise<BuiltEntry[]> {
  const { bundles } = await build({
    ...config,
    config: false,
    cwd: new URL('..', import.meta.url).pathname,
    dts: false,
    publint: false,
    logLevel: 'error',
    write: false,
    // Without it, a build that writes nothing still empties dist
    clean: false,
  })
  const files = new Map(
    bundles
      .flatMap(({ chunks }) => chunks)
      .flatMap((chunk) => (chunk.type === 'chunk' ? [[chunk.fileName, chunk] as const] : [])),
  )
  return entries.map((entry) => {
    const imports = new Set([entry])
    let code = ''
    // A set hands out what is added to it on the way
    for (const name of imports) {
      const file = files.get(name)
      if (!file) continue
      code += file.code
      for (const imported of file.imports) imports.add(imported)
    }
    return { code, imports, exports: files.get(entry)?.exports.toSorted() ?? [] }
  })
}

test('the web entry leaves React Native out, and both entries export the same names', async () => {
  const [web, native] = await builtEntries('index.js', 'index.native.js')
  expect(web?.exports).toContain('FlowContainer')
  expect(native?.exports).toEqual(web?.exports)

  expect(web?.imports).toContain('web/button.js')
  expect(web?.code).not.toMatch(/react-native|\bnative\//)
  expect([...(web?.imports ?? [])].filter((name) => !name.endsWith('.js'))).toEqual([
    'react/jsx-runtime',
    'react',
  ])

  expect(native?.imports).toContain('react-native')
  expect([...(native?.imports ?? [])].filter((name) => name.startsWith('web/'))).toEqual([])
})
