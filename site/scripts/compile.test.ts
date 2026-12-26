import { resolve } from 'node:path'
import { expect, test } from 'vitest'
import { compileSamples, readErrors } from './compile.ts'
import { parseDocument } from './document.ts'
import { samplesOf } from './samples.ts'

const root = resolve(import.meta.dirname, '../..')

function compile(documents: Record<string, string>) {
  return compileSamples(
    root,
    Object.entries(documents).flatMap(
      ([path, text]) => samplesOf(parseDocument(path, text)).modules,
    ),
  )
}

test('names the line of the document, in a list and after a hidden setup', async () => {
  const problems = await compile({
    'docs/a.md':
      '1. One\n\n   ```ts\n   const a: string = 1\n   ```\n\n<!-- sample setup\nconst b: number = 1\n-->\n\n```ts\nb.length\n```\n',
  })
  expect(problems.toSorted((a, b) => a.line - b.line)).toEqual([
    {
      path: 'docs/a.md',
      line: 4,
      message: "TS2322: Type 'number' is not assignable to type 'string'. (column 10)",
    },
    {
      path: 'docs/a.md',
      line: 12,
      message: "TS2339: Property 'length' does not exist on type 'number'. (column 3)",
    },
  ])
}, 30_000)

test('reads the workspace from source, and finds an API that does not exist', async () => {
  const problems = await compile({
    'docs/a.md':
      "```ts [flow.ts]\nimport { defineFlow } from '@intentflow/core'\nexport const define = defineFlow\n```\n\n```ts\nimport { define } from './flow.ts'\nimport { defineScreen } from '@intentflow/core'\nexport { define, defineScreen }\n```\n",
  })
  expect(problems).toHaveLength(1)
  expect(problems[0]).toMatchObject({ path: 'docs/a.md', line: 8 })
}, 30_000)

test('a syntax error in one document hides nothing in another', async () => {
  const problems = await compile({
    'docs/a.md': '```ts\nconst = 1\n```\n',
    'docs/b.md': '```ts\nmissing()\n```\n',
  })
  expect(new Set(problems.map(({ path }) => path))).toEqual(new Set(['docs/a.md', 'docs/b.md']))
}, 30_000)

test('types that a sample adds to a package do not reach the others', async () => {
  const problems = await compile({
    'docs/a.md':
      "```ts\nimport { createTheme } from '@intentflow/ui'\nconst theme = createTheme({ colors: { brand: '#0d9488' } })\ndeclare module '@intentflow/ui' {\n  interface Register {\n    theme: typeof theme\n  }\n}\n```\n\n```tsx\nimport { Stack } from '@intentflow/ui'\nexport const stack = <Stack backgroundColor=\"$brand\" />\n```\n",
  })
  expect(problems.map(({ line }) => line)).toEqual([13])
}, 30_000)

test('keeps the explanation below an error, and refuses output it does not know', () => {
  expect(readErrors('src/a.ts(3,5): error TS1: No.\n  Because of this.\n', (path) => path)).toEqual(
    [{ path: 'src/a.ts', line: 3, message: 'TS1: No.\n      Because of this.' }],
  )
  expect(() => readErrors("error TS5023: Unknown option 'x'.", (path) => path)).toThrow('TS5023')
})
