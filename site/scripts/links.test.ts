import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { parseDocument } from './document.ts'
import { checkLinks, existsExactly } from './links.ts'

const files: Record<string, string> = {
  'README.md': '# IntentFlow',
  'docs/README.md': '# Docs',
  'docs/concepts/flows.md': '# Flows\n\n## Child Flows',
  'packages/core/README.md': '# Core',
  LICENSE: '',
}

function messages(target: string): string[] {
  const from = parseDocument('docs/guides/start.md', `# Start\n\n[link](${target})`)
  return checkLinks(
    from,
    (path) => (path === from.path ? from : parseDocument(path, files[path] ?? '')).anchors,
    (path) => path in files || path === from.path || path === 'docs/concepts',
  ).map(({ message }) => message)
}

test.each([
  '../concepts/flows.md',
  '../concepts/flows.md#child-flows',
  '../concepts',
  '../README.md',
  '../../packages/core/README.md',
  '../../LICENSE',
  '#start',
  'https://example.com/missing',
  'mailto:someone@example.com',
  'https://github.com/oojacoboo/intentflow',
  'https://github.com/oojacoboo/intentflow/blob/main/LICENSE',
  'https://intentflow.ing/',
  'https://intentflow.ing/docs/',
  'https://intentflow.ing/docs/concepts/flows#child-flows',
])('accepts %s', (target) => {
  expect(messages(target)).toEqual([])
})

test.each([
  ['./flows.md', 'leads to docs/guides/flows.md, which does not exist'],
  ['../concepts/flows.md#parents', 'leads to #parents, which docs/concepts/flows.md does not have'],
  ['#end', 'leads to #end, which docs/guides/start.md does not have'],
  ['/docs/concepts/flows', 'is not relative, so it does not work on GitHub'],
  ['../../../elsewhere.md', 'leads out of the repo'],
  ['http://intentflow.ing/', 'has to use https'],
  ['https://intentflow.ing/docs/flows', 'leads to docs/flows.md, which does not exist'],
  [
    'https://github.com/oojacoboo/intentflow/blob/main/docs/old.md',
    'leads to docs/old.md, which does not exist',
  ],
])('refuses %s', (target, problem) => {
  expect(messages(target)).toEqual([`${target} ${problem}`])
})

test('a path has to be spelled as it is, also on a disk that does not care', async () => {
  const root = await mkdtemp(join(tmpdir(), 'links-'))
  try {
    await mkdir(join(root, 'docs'))
    await writeFile(join(root, 'docs/Flows.md'), '')
    expect(existsExactly(root, 'docs/Flows.md')).toBe(true)
    expect(existsExactly(root, 'docs/')).toBe(true)
    expect(existsExactly(root, 'docs/flows.md')).toBe(false)
    expect(existsExactly(root, 'docs/Flows.md/more')).toBe(false)
  } finally {
    await rm(root, { recursive: true })
  }
})
