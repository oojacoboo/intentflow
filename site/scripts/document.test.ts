import { describe, expect, test } from 'vitest'
import { descriptionOf, parseDocument, titleOf } from './document.ts'

const fence = '```'

test('finds code, links, inline code and anchors with their lines', () => {
  const document = parseDocument(
    'docs/page.md',
    `# The \`defineFlow\` Function

Read [the guide](./guide.md#first-steps) and run
\`make check\`, or see ![a picture](flow.png).

| Page | Link |
|---|---|
| One | [one](one.md) |
| Two | [two](two.md) |

1. In a list:

   ${fence}ts continue
   const a = 1
     const b = 2
   ${fence}

<a id="by-hand"></a>

## Same
## Same
`,
  )

  expect(document.links).toEqual([
    { target: './guide.md#first-steps', line: 3 },
    { target: 'flow.png', line: 4 },
    { target: 'one.md', line: 8 },
    { target: 'two.md', line: 9 },
  ])
  expect(document.inlineCode).toEqual([
    { code: 'defineFlow', line: 1 },
    { code: 'make check', line: 4 },
  ])
  expect(document.parts).toEqual([
    {
      type: 'code',
      block: {
        language: 'ts',
        info: 'continue',
        code: 'const a = 1\n  const b = 2\n',
        line: 13,
        indent: 3,
      },
    },
  ])
  expect([...document.anchors]).toEqual(['the-defineflow-function', 'by-hand', 'same', 'same-1'])
})

test('reads links in HTML, and none in code', () => {
  const document = parseDocument(
    'docs/page.md',
    `<a href="./other.md">Other</a>\n\n\`[not](a-link.md)\`\n\n${fence}md\n[nor](this.md)\n${fence}\n`,
  )
  expect(document.links).toEqual([{ target: './other.md', line: 1 }])
})

test('finds a link with a space at the line where it is', () => {
  const document = parseDocument('a.md', 'Text,\nthen [a file](<my file.md>).')
  expect(document.links).toEqual([{ target: 'my%20file.md', line: 2 }])
})

test('takes frontmatter for neither a heading nor a shift of the lines', () => {
  const document = parseDocument('a.md', '---\ntitle: Page\n---\n\n[link](b.md)\n')
  expect(document.anchors.size).toBe(0)
  expect(document.links[0]?.line).toBe(5)
})

describe('titleOf', () => {
  test('is the text of the first heading', () => {
    expect(titleOf('Intro\n\n# Using `flows`, *Quickly*\n\n## Later')).toBe('Using flows, Quickly')
  })
  test('is nothing without a heading', () => {
    expect(titleOf('Only text')).toBeUndefined()
  })
})

test.each([
  [
    'the first paragraph, on one line and without marks',
    '# Flows\n\nA **Flow** is one thing.\nIt has [states](./states.md) and `props`.\n\nMore.',
    'A Flow is one thing. It has states and props.',
  ],
  [
    'not what introduces a sample',
    '# Errors\n\nIt has a code. This one came back:',
    'It has a code.',
  ],
  ['a sentence that is all there is', '# Errors\n\nThis one came back:', 'This one came back:'],
  ['not a list or a table', '- One.\n\n| A |\n|---|\n| B |\n\nThe text.', 'The text.'],
  [
    'as many whole sentences as fit',
    `# Long\n\n${'The words. '.repeat(30)}`,
    'The words. '.repeat(18).trim(),
  ],
  ['nothing when there is no paragraph', '# Empty', undefined],
])('the description of a page is %s', (_name, text, description) => {
  expect(descriptionOf(text)).toBe(description)
})
