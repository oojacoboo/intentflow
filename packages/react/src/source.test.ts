import { expect, test } from 'vitest'

// @ts-expect-error Vite provides it; TypeScript has no type for it here
const modules = import.meta.glob('./**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const sources = Object.entries(modules).filter(([path]) => !/\.test(-d)?\./.test(path))

test('the scan sees the source', () => {
  expect(sources.length).toBeGreaterThan(15)
})

test.each(sources)('%s runs without a browser', (_, source) => {
  expect(source).not.toMatch(/\b(document|window|navigator|localStorage|HTML\w*Element)\b/)
  expect(source).not.toMatch(/['"](react-dom|@intentflow\/ui|@xstate\/react)/)
})

test.each(sources)(
  '%s takes only types from xstate, and AG-UI only in its adapter',
  (path, source) => {
    expect(source).not.toMatch(/import (?!type )[^']* from 'xstate'/)
    expect(source.includes("'@ag-ui/")).toBe(path === './agui-client.ts')
  },
)
