import { expect, test } from 'vitest'

// @ts-expect-error Vite provides it; TypeScript has no type for it here
const modules = import.meta.glob('./**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const sources = Object.entries(modules).filter(([path]) => !/\.test(-d)?\./.test(path))

const withoutComments = (source: string) =>
  source.replaceAll(/\/\*[\s\S]*?\*\//g, '').replaceAll(/(^|\s)\/\/.*/g, '$1')

// The list of core's source test. Hermes and React Native do not have the first three, and an id from
// Math.random can be guessed. The others are a browser's, or draw in one
const forbidden = [
  /\.toSorted\b/,
  /\bArray\.fromAsync\b/,
  /\b(?:crypto\.)?randomUUID\b/,
  /\bMath\.random\b/,
  /\b(?:document|window|navigator|localStorage|sessionStorage|indexedDB|BroadcastChannel)\b/,
  /\b(?:matchMedia|getComputedStyle|customElements|(?:HTML\w*)?Element)\b/,
  // The globals, not a property, a field or a text with that name
  /(?<![.'])\b(?:location|history)\b(?!'|\??:)/,
  /(?<=['"])(?:react-dom|@intentflow\/ui|@xstate\/react)\b/,
]

const faultsOf = (source: string): string[] => {
  const code = withoutComments(source)
  return forbidden.flatMap((pattern) => pattern.exec(code)?.[0] ?? [])
}

test('the scan sees the source', () => {
  expect(sources.length).toBeGreaterThan(12)
})

test.each(sources)('%s runs without a browser, and on a phone', (_, source) => {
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
  ['react-dom', "import { createPortal } from 'react-dom'"],
  ['@intentflow/ui', "import { FlowContainer } from '@intentflow/ui'"],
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

test.each(sources)(
  '%s imports no server, and AG-UI only where a model is asked',
  (path, source) => {
    expect(source).not.toMatch(/['"](node:|@intentflow\/server)/)
    expect(/['"]@ag-ui\//.test(source)).toBe(path === './agui-agent.ts')
  },
)

test.each(sources)('%s runs no machine of its own, except for a test', (path, source) => {
  if (path.startsWith('./testing')) return
  expect(source).not.toMatch(/import (?!type )[^']* from 'xstate'/)
})
