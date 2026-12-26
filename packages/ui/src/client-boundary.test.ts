import { expect, test, vi } from 'vitest'

async function isClientModule(path: string) {
  const { default: source } = await vi.importActual<{ default: string }>(`${path}?raw`)
  return source.startsWith("'use client'")
}

test.each(['button', 'flow-container', 'input', 'text'])(
  '%s, which needs the browser, is a client component',
  async (name) => {
    expect(await isClientModule(`./web/${name}.tsx`)).toBe(true)
  },
)

test('the entry and the theme can be read by a server component', async () => {
  expect(await isClientModule('./index.ts')).toBe(false)
  expect(await isClientModule('./theme.ts')).toBe(false)
})
