import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  createAgUiClient,
  createClientRegistry,
  FlowHost,
  IntentFlowProvider,
} from '@intentflow/react'
import { createElement, type ComponentType } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { parseDocument } from './document.ts'
import { samplesOf } from './samples.ts'

const site = resolve(import.meta.dirname, '..')
let page: string
let folder: string

/** The samples of the home page as files that import each other, as a reader would copy them */
beforeAll(async () => {
  page = await readFile(join(site, 'index.md'), 'utf8')
  folder = await mkdtemp(join(tmpdir(), 'home-page-'))
  await symlink(join(site, 'node_modules'), join(folder, 'node_modules'))
  for (const { path, lines } of samplesOf(parseDocument('site/index.md', page)).modules) {
    await mkdir(dirname(join(folder, path)), { recursive: true })
    await writeFile(join(folder, path), lines.map(({ code }) => code).join('\n'))
  }
})

afterAll(() => rm(folder, { recursive: true, force: true }))

const textOf = (html: string) =>
  html
    .replaceAll(/<[^>]*>/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim()

/** What the figure at the top of the page says */
function readFigure() {
  const [figure = ''] = /<figure[^]*<\/figure>/.exec(page) ?? []
  const all = (pattern: RegExp) =>
    [...figure.matchAll(pattern)].map(([, text = '']) => textOf(text))
  const terms = all(/<dt>(.*?)<\/dt>/g)
  const facts = all(/<dd>(.*?)<\/dd>/g)
  return {
    label: /aria-label="([^"]*)"/.exec(figure)?.[1] ?? '',
    message: all(/<p class="bubble">(.*?)<\/p>/g)[0] ?? '',
    facts: Object.fromEntries(terms.map((term, index) => [term, facts[index]])),
    screen: [
      ...all(/<p class="screen-title">(.*?)<\/p>/g),
      ...all(/<span>(.*?)<\/span>/g),
      ...all(/<span class="screen-button">(.*?)<\/span>/g),
    ],
    state: all(/<li class="state-current">(.*?)<\/li>/g)[0],
  }
}

test('the code on the home page does what the figure above it shows', async () => {
  const { handler } = (await import(/* @vite-ignore */ join(folder, 'server.ts'))) as {
    handler: (request: Request) => Promise<Response>
  }
  const { PlaceOrder } = (await import(/* @vite-ignore */ join(folder, 'place-order.tsx'))) as {
    PlaceOrder: ComponentType
  }
  const answers: Promise<string>[] = []
  const client = createAgUiClient({
    url: 'https://shop.test/agent',
    fetch: async (url, init) => {
      const response = await handler(new Request(url, init))
      answers.push(response.clone().text())
      return response
    },
  })
  const figure = readFigure()

  await client.prompt(figure.message)

  const { flows } = client.getState()
  expect(flows).toHaveLength(1)
  const [flow] = flows
  const answer = (await Promise.all(answers)).join('')
  const events = [...answer.matchAll(/^data: ?(.*)$/gm)].map(
    ([, text = '']) => JSON.parse(text) as { type: string; delta?: string },
  )
  const entities = JSON.parse(
    events
      .filter(({ type }) => type === 'TOOL_CALL_ARGS')
      .map(({ delta }) => delta)
      .join(''),
  ) as Record<string, unknown>

  expect(figure.facts).toEqual({
    Intent: flow?.intentId,
    'Asked for': Object.entries(entities)
      .map(([name, value]) => `${name}: ${String(value)}`)
      .join(', '),
    'Filled in': `drink: ${String(flow?.props['drink'])}, total: ${Number(flow?.props['total']).toFixed(2)}`,
  })
  expect(figure.state).toBe(flow?.state)
  // What a screen reader says in place of the figure
  expect(figure.label).toContain(`Someone writes: ${figure.message}.`)

  const screen = renderToStaticMarkup(
    createElement(
      IntentFlowProvider,
      { client, registry: createClientRegistry({ 'order.place': PlaceOrder }) },
      createElement(FlowHost),
    ),
  )
  expect(figure.screen).toHaveLength(4)
  for (const text of figure.screen) expect(textOf(screen)).toContain(text)
})
