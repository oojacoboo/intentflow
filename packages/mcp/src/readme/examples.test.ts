import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { build, mergeConfig } from 'vite'
import { expect, test } from 'vitest'
import viewConfig from './vite.config.test-d.ts'

test.each([
  ['ts', 'booking-flow.test-d.ts'],
  ['ts', 'registry.test-d.ts'],
  ['ts', 'mcp.test-d.ts'],
  ['ts', 'stdio.test-d.ts'],
  ['ts', 'http.test-d.ts'],
  ['tsx', 'main.test-d.tsx'],
  ['html', 'index.test.html'],
  ['ts', 'vite.config.test-d.ts'],
])('the README shows the %s example %s that is compiled here', async (language, file) => {
  const readme = await readFile(new URL('../../README.md', import.meta.url), 'utf8')
  const example = await readFile(new URL(file, import.meta.url), 'utf8')
  const shown = example
    .replaceAll(/\.test(-d)?\./g, '.')
    // The view has a folder of its own there
    .replace(
      "import { bookingFlow } from './booking-flow.ts'\n\nfunction",
      "import { bookingFlow } from '../booking-flow.ts'\n\nfunction",
    )
  expect(readme).toContain(`\`\`\`${language}\n${shown}\`\`\`\n`)
})

test('the README installs every package that its examples import', async () => {
  const readme = await readFile(new URL('../../README.md', import.meta.url), 'utf8')
  const installed = [...readme.matchAll(/^npm install (.+)$/gm)].flatMap(([, names = '']) =>
    names.split(' ').filter((name) => !name.startsWith('--')),
  )
  const imported = [...readme.matchAll(/ from '((?:@[\w-]+\/)?[\w-]+)/g)]
    .map(([, name = '']) => name)
    .filter((name) => name !== 'node')
  expect(imported).toContain('@modelcontextprotocol/server')
  expect(installed).toEqual(expect.arrayContaining(imported))
})

test('the view builds into one file that needs nothing else', async () => {
  const input = fileURLToPath(new URL('./index.test.html', import.meta.url))
  const result = await build(
    mergeConfig(viewConfig, {
      configFile: false,
      logLevel: 'warn',
      resolve: { conditions: ['@intentflow/source', 'module', 'browser', 'production'] },
      build: { write: false, rolldownOptions: { input } },
    }),
  )
  const outputs = 'output' in result ? result.output : []
  expect(outputs.map(({ fileName }) => fileName)).toEqual(['index.test.html'])
  const asset = outputs.find(({ type }) => type === 'asset')
  const html = asset && 'source' in asset ? String(asset.source) : ''
  expect(html).toContain('Your table is booked')
  // The scripts name tags as well, so only the page around them is looked at
  const page = html.replaceAll(/<script type="module" crossorigin>[^]*<\/script>/g, '')
  expect(page).not.toBe(html)
  expect(page).not.toMatch(/ (src|href)=/)
}, 30_000)
