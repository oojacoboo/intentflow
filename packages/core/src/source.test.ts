import { expect, test } from 'vitest'

// @ts-expect-error Vite provides it; TypeScript has no type for it here
const modules = import.meta.glob('./**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const isTest = (path: string) => /\.test(-d)?\./.test(path) || path.startsWith('./runtime/testing/')

const sources = Object.entries(modules).filter(([path]) => !isTest(path))

const withoutComments = (source: string) =>
  source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/(^|\s)\/\/.*/g, '$1')

/** What a file imports and passes on, by the names in its `from`, `import` and `import()` */
const importsOf = (source: string) =>
  [...withoutComments(source).matchAll(/\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g)].map(
    ([, specifier = '']) => specifier,
  )

// Hermes and React Native do not have the first three, and an id from Math.random can be guessed
const forbidden = [
  /\.toSorted\b/,
  /\bArray\.fromAsync\b/,
  /\b(?:crypto\.)?randomUUID\b/,
  /\bMath\.random\b/,
  /\b(?:document|window|navigator|localStorage|sessionStorage|indexedDB|BroadcastChannel)\b/,
  /\b(?:matchMedia|getComputedStyle|customElements|(?:HTML\w*)?Element)\b/,
  // The globals, not a property, a field or a text with that name
  /(?<![.'])\b(?:location|history)\b(?!'|\??:)/,
]

/** What the source has that does not run in every client, or is no dependency of this package */
function faultsOf(source: string): string[] {
  const code = withoutComments(source)
  return [
    ...importsOf(source).filter((specifier) => !/^(?:\.|zod(?:\/|$)|xstate$)/.test(specifier)),
    ...forbidden.flatMap((pattern) => pattern.exec(code)?.[0] ?? []),
  ]
}

test('the scan sees the source', () => {
  expect(sources.length).toBeGreaterThan(30)
  expect(sources.map(([path]) => path)).toContain('./runtime/matching/keyword.ts')
})

test.each(sources)('%s runs in every client, on zod and xstate alone', (_, source) => {
  expect(faultsOf(source)).toEqual([])
})

test.each([
  ['.toSorted', 'const sorted = [2, 1].toSorted()'],
  ['Array.fromAsync', 'await Array.fromAsync(pieces)'],
  ['crypto.randomUUID', 'const id = crypto.randomUUID()'],
  ['Math.random', 'const id = Math.random()'],
  ['document', 'document.title = "Flow"'],
  ['HTMLInputElement', 'let field: HTMLInputElement'],
  ['Element', 'let field: Element'],
  ['location', 'const path = location.pathname'],
  ['history', 'history.back()'],
  ['matchMedia', "matchMedia('(width > 600px)')"],
  ['getComputedStyle', 'getComputedStyle(card)'],
  ['customElements', "customElements.define('flow-card', Card)"],
  ['indexedDB', "indexedDB.open('flows')"],
  ['BroadcastChannel', "new BroadcastChannel('flows')"],
  ['node:crypto', "import { randomBytes } from 'node:crypto'"],
  ['ai', "import {\n  tool,\n} from 'ai'"],
  ['@ag-ui/core', "export type { Message } from '@ag-ui/core'"],
  ['@intentflow/react', "await import('@intentflow/react')"],
  ['node:fs', "import 'node:fs'"],
])('the scan finds %s', (fault, source) => {
  expect(faultsOf(source)).toEqual([fault])
})

test.each([
  ['comments', '/** Not in the document */\nlist.sort() // instead of list.toSorted()'],
  [
    'a field that is named like a global',
    "const order = { location: shop.location, type: 'history' }",
  ],
])('the scan leaves %s alone', (_, source) => {
  expect(faultsOf(source)).toEqual([])
})

test('only machine.ts takes more than types from xstate', () => {
  const callers = sources.filter(([, source]) =>
    /\b(?:import|export) (?!type )[^'"]* from 'xstate'/.test(source),
  )
  expect(callers.map(([path]) => path)).toEqual(['./machine.ts'])
})

test('no file imports AG-UI, tests included', () => {
  const importers = Object.entries(modules).filter(
    ([path, source]) =>
      path !== './source.test.ts' &&
      importsOf(source).some((specifier) => specifier.startsWith('@ag-ui/')),
  )
  expect(importers).toEqual([])
})

test('the root entry does not load the runtime', () => {
  const reached = new Set<string>()
  const visit = (path: string) => {
    if (reached.has(path)) return
    reached.add(path)
    const source = modules[path]
    if (source === undefined) throw new Error(`${path} is imported and missing`)
    for (const specifier of importsOf(source)) {
      if (!specifier.startsWith('.')) continue
      visit(`.${new URL(specifier, `file://${path.slice(1)}`).pathname}`)
    }
  }
  visit('./index.ts')
  expect(reached.size).toBeGreaterThan(5)
  expect([...reached].filter((path) => path.startsWith('./runtime'))).toEqual([])
})
