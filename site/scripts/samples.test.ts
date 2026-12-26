import { describe, expect, test } from 'vitest'
import { parseDocument } from './document.ts'
import { samplesOf } from './samples.ts'

function read(...parts: string[]) {
  const { modules, ...rest } = samplesOf(parseDocument('docs/page.md', parts.join('\n\n')))
  return {
    ...rest,
    modules: modules.map(({ path, lines, isIsolated }) => ({
      path,
      code: lines.map(({ code }) => code),
      lines: lines.map(({ line }) => line),
      isIsolated,
    })),
  }
}
const sample = (info: string, code: string) => `\`\`\`${info}\n${code}\n\`\`\``

test('makes a module of each sample, and none of other languages', () => {
  const { modules, blockCount, problems } = read(
    sample('ts', 'const a = 1'),
    sample('json', '{}'),
    sample('tsx', '<p />'),
    sample('typescript', 'const c = 1'),
    sample('', 'plain'),
  )
  expect(modules.map(({ path }) => path)).toEqual([
    'sample-line-1.ts',
    'sample-line-9.tsx',
    'sample-line-13.ts',
  ])
  expect(blockCount).toBe(3)
  expect(problems).toEqual([])
})

test('skips an ignored sample and counts it', () => {
  const { modules, blockCount, skippedCount } = read(
    sample('ts ignore', '???'),
    sample('tsx ignore', '???'),
    sample('ts', 'const a = 1'),
  )
  expect(modules).toHaveLength(1)
  expect({ blockCount, skippedCount }).toEqual({ blockCount: 3, skippedCount: 2 })
})

describe('continue', () => {
  test('adds to the sample before it, over blocks of other languages', () => {
    const { modules } = read(
      sample('ts', 'const a = 1'),
      sample('sh', 'make start'),
      sample('ts continue', 'a + 1'),
    )
    expect(modules).toEqual([
      {
        path: 'sample-line-1.ts',
        code: ['const a = 1', 'a + 1'],
        lines: [2, 10],
        isIsolated: false,
      },
    ])
  })

  test('makes the module TSX when any part of it is', () => {
    const { modules } = read(sample('ts', 'const a = 1'), sample('tsx continue', '<p>{a}</p>'))
    expect(modules[0]?.path).toBe('sample-line-1.tsx')
  })

  test('adds to a file by its name', () => {
    const { modules } = read(
      sample('ts [flow.ts]', 'const a = 1'),
      sample('ts [server.ts]', 'const b = 1'),
      sample('ts continue [flow.ts]', 'a + 1'),
      sample('ts continue', 'a + 2'),
    )
    expect(modules.map(({ path, code }) => [path, code])).toEqual([
      ['flow.ts', ['const a = 1', 'a + 1', 'a + 2']],
      ['server.ts', ['const b = 1']],
    ])
  })

  test.each([
    [[sample('ts continue', 'a')], 'there is no checked sample before this one to continue'],
    [
      [sample('ts ignore', 'a'), sample('ts continue', 'a')],
      'there is no checked sample before this one to continue',
    ],
    [
      [sample('ts', 'a'), sample('ts continue [b.ts]', 'a')],
      'there is no sample b.ts before this one to continue',
    ],
  ])('is a problem without a sample to continue', (parts, message) => {
    expect(read(...parts).problems.map((problem) => problem.message)).toEqual([message])
  })
})

describe('names', () => {
  test('come from the tab of a code group or from a comment', () => {
    const { modules, problems } = read(
      '::: code-group',
      sample('ts [server/flow.ts] {1,3}', 'const a = 1'),
      ':::',
      '<!-- sample file view/main.tsx -->',
      sample('tsx', '<p />'),
    )
    expect(modules.map(({ path }) => path)).toEqual(['server/flow.ts', 'view/main.tsx'])
    expect(problems).toEqual([])
  })

  test('that are no files are only labels', () => {
    expect(read(sample('ts [Bun]', 'a')).modules[0]?.path).toBe('sample-line-1.ts')
  })

  test('can be used once', () => {
    const { problems } = read('`a.ts`', sample('ts [a.ts]', 'a'), sample('ts [a.ts]', 'b'))
    expect(problems).toEqual([
      {
        path: 'docs/page.md',
        line: 7,
        message: 'a.ts is already the sample on line 3; add "continue" to extend it',
      },
    ])
  })
})

describe('comments', () => {
  test('put code before the next sample, with its own lines', () => {
    const { modules } = read(
      "<!-- sample setup\nimport * as z from 'zod'\n-->",
      sample('ts', 'z.string()'),
      sample('ts', 'const b = 1'),
    )
    expect(modules.map(({ code, lines }) => ({ code, lines }))).toEqual([
      { code: ["import * as z from 'zod'", 'z.string()'], lines: [2, 6] },
      { code: ['const b = 1'], lines: [10] },
    ])
  })

  test('hold a file that the reader does not see', () => {
    const { modules, blockCount } = read(
      '<!-- sample file shop.ts\nexport const price = 4\n-->',
      sample('ts', "import { price } from './shop.ts'"),
    )
    expect(modules.map(({ path }) => path)).toEqual(['shop.ts', 'sample-line-5.ts'])
    expect(blockCount).toBe(1)
  })

  test('about something else are left alone', () => {
    expect(read('<!-- a note -->', '<!-- samples follow -->').problems).toEqual([])
  })

  test.each([
    ['<!-- sample -->'],
    ['<!-- sample setup -->'],
    ['<!-- sample file -->'],
    ['<!-- sample file ../flow.ts -->'],
    ['<!-- sample file /tmp/flow.ts -->'],
    ['<!-- sample files a.ts -->'],
  ])('%s is a problem', (comment) => {
    expect(read(comment, sample('ts', 'a')).problems).toHaveLength(1)
  })

  test('without a sample after them are a problem', () => {
    expect(read('<!-- sample setup\na\n-->').problems[0]?.message).toBe(
      'there is no sample after this comment',
    )
  })

  test('cannot prepare a sample that is ignored', () => {
    const { problems } = read('<!-- sample setup\na\n-->', sample('ts ignore', 'a'))
    expect(problems).toHaveLength(1)
  })
})

test('a mistyped word is a problem instead of a sample that is checked by itself', () => {
  expect(read(sample('ts contine', 'a')).problems[0]?.message).toBe(
    'unknown words after "ts": contine',
  )
})

test('a sample that adds types to a package is kept from the others', () => {
  const { modules } = read(
    sample('ts', "declare module '@intentflow/ui' {}"),
    sample('ts', 'const a = 1'),
  )
  expect(modules.map(({ isIsolated }) => isIsolated)).toEqual([true, false])
})

describe('the name of a file', () => {
  const message = 'no reader sees the name flow.ts; say it in the text, in backticks'
  const named = sample('ts [flow.ts]', 'export const a = 1')

  test('is reported when the text does not say it', () => {
    expect(read('Save this:', named).problems).toEqual([{ path: 'docs/page.md', line: 3, message }])
    expect(read('Save flow.ts:', named).problems).toHaveLength(1)
  })

  test('may be in the text, before or after, or on the tab of a code group', () => {
    expect(read('Save this as `flow.ts`:', named).problems).toEqual([])
    expect(read(named, 'That was `flow.ts`.').problems).toEqual([])
    expect(read('::: code-group', named, ':::').problems).toEqual([])
    expect(read('::: code-group', ':::', named).problems).toHaveLength(1)
  })

  test('is needed once for a file that goes on', () => {
    const more = sample('ts continue [flow.ts]', 'a + 1')
    expect(read('Save this as `flow.ts`:', named, more).problems).toEqual([])
    expect(read(named, more).problems).toHaveLength(1)
  })
})
