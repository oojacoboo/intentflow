import { expect, test } from 'vitest'

// @ts-expect-error Vite provides it; TypeScript has no type for it here
const modules = import.meta.glob(['./*.ts', './{components,flows,screen}/**/*.{ts,tsx}'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

const sources = Object.entries(modules).filter(([path]) => !/\.test\./.test(path))

// Hermes and React Native do not have the first three. The tests run in Node, which has them all
const forbidden =
  /\.toSorted\b|\bArray\.fromAsync\b|\brandomUUID\b|\b(?:document|window|localStorage|sessionStorage)\./

test('the scan sees the source', () => {
  expect(sources.map(([path]) => path)).toEqual(
    expect.arrayContaining(['./index.ts', './flows/place-order.tsx', './screen/connection.ts']),
  )
})

test.each(sources)('%s runs on a phone', (_, source) => {
  expect(forbidden.exec(source)?.[0]).toBeUndefined()
})
