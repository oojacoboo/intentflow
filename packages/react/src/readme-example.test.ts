import { expect, test } from 'vitest'

test('the README shows the example that is compiled here', async () => {
  // @ts-expect-error Vite reads the file as text; TypeScript has no type for it
  const readme = (await import('../README.md?raw')) as { default: string }
  // @ts-expect-error see above
  const example = (await import('./readme-example.test-d.tsx?raw')) as { default: string }
  const shown = example.default
    .replace(
      "import type { orderFlow as placeOrderFlow } from './order-flow.test.fixture.ts'",
      "import type { placeOrderFlow } from './flows.ts'",
    )
    // This package does not depend on the one that draws the overlays
    .replace(
      'import { useState }',
      "import { FlowContainer } from '@intentflow/ui'\nimport { useState }",
    )
    .replace('<FlowHost />', '<FlowHost container={FlowContainer} />')
  expect(readme.default).toContain(`\`\`\`tsx\n${shown}\`\`\`\n`)
})
