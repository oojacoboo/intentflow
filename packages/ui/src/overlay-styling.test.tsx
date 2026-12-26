import { renderToStaticMarkup } from 'react-dom/server'
import { expect, test } from 'vitest'
import { FlowContainer } from './index.ts'

const overlay = (displayMode: 'modal' | 'sheet' | 'fullscreen') =>
  renderToStaticMarkup(
    <FlowContainer displayMode={displayMode} dismissable onDismiss={() => {}} instanceId="flow-1">
      Latte
    </FlowContainer>,
  )

/** What the rules no stronger than this one class name set, whatever media query they are in */
function propertiesOf(selector: string): string[] {
  const rules = overlay('modal').matchAll(/([^{}]+)\{([^{}]*)\}/g)
  const properties = [...rules]
    .filter(([, selectors]) => selectors?.trim().replace(':where([open])', '') === selector)
    .flatMap(([, , declarations]) => declarations?.split(';') ?? [])
    .map((declaration) => declaration.slice(0, declaration.indexOf(':')))
  return [...new Set(properties)].toSorted()
}

async function documentedHooks() {
  // @ts-expect-error Vite reads the file as text; TypeScript has no type for it
  const { default: readme } = (await import('../README.md?raw')) as { default: string }
  return [...readme.matchAll(/^\| `(\.if-dialog\S*)` \|[^|]*\|([^|]*)\|$/gm)].map(
    ([, selector = '', properties = '']) => ({
      selector,
      properties: [...properties.matchAll(/`([\w-]+)`/g)].map(([, name = '']) => name).toSorted(),
    }),
  )
}

test("the README lists every class name of an overlay, with what the kit's style sheet sets", async () => {
  const hooks = await documentedHooks()
  expect(hooks.map(({ selector }) => selector)).toEqual([
    '.if-dialog',
    '.if-dialog::backdrop',
    '.if-dialog-modal',
    '.if-dialog-sheet',
    '.if-dialog-fullscreen',
    '.if-dialog-panel',
    '.if-dialog-close',
  ])
  expect(hooks).toEqual(
    hooks.map(({ selector }) => ({ selector, properties: propertiesOf(selector) })),
  )
})

test('the parts of an overlay are where the README says', () => {
  for (const displayMode of ['modal', 'sheet', 'fullscreen'] as const) {
    expect(overlay(displayMode)).toMatch(
      new RegExp(
        `<dialog class="[^"]*\\bif-dialog if-dialog-${displayMode}"[^>]*>` +
          '<div class="[^"]*\\bif-dialog-panel"><div class="if-dialog-close"><button.*</button></div>Latte</div></dialog>',
      ),
    )
  }
})
