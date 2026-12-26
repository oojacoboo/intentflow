import { expect, test } from 'vitest'

// @ts-expect-error Vite reads the files as text; TypeScript has no type for it
const texts = import.meta.glob(['../README.md', './readme-*'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

/** What the files are called in the README, where they belong to an application */
const names = {
  './shop.test.fixture.ts': './shop.ts',
  './readme-question.test.fixture.tsx': './question.tsx',
  './readme-choices.test.fixture.ts': './choices.ts',
}

function shownAs(path: string): string {
  return Object.entries(names).reduce(
    (text, [file, name]) => text.replace(file, name),
    texts[path]!,
  )
}

test.each([
  './readme-agent.test-d.ts',
  './readme-question.test.fixture.tsx',
  './readme-feed.test.fixture.tsx',
  './readme-choices.test.fixture.ts',
])('the README shows %s as it is compiled and tested here', (path) => {
  expect(texts['../README.md']).toContain(`\n${shownAs(path)}\`\`\`\n`)
})

test('the README shows the page that is compiled here, with the container of the overlays', () => {
  // This package does not depend on the one that draws them
  const page = shownAs('./readme-example.test-d.tsx')
    .replace(
      'import { useState }',
      "import { FlowContainer } from '@intentflow/ui'\nimport { useState }",
    )
    .replace('<FlowHost />', '<FlowHost container={FlowContainer} />')
  expect(texts['../README.md']).toContain(`\`\`\`tsx\n${page}\`\`\`\n`)
})
