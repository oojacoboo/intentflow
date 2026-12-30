import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { siteAddress } from './links.ts'
import { docsSidebar } from './sidebar.ts'

const github = 'https://github.com/oojacoboo/intentflow'

test.each([
  ['./intents.md', '/docs/concepts/intents.md'],
  ['../README.md#status', '/docs/#status'],
  ['../targets/README.md', '/docs/targets/'],
  ['../guides/building-flows.md#step-1', '/docs/guides/building-flows.md#step-1'],
  ['../../packages/core/README.md', `${github}/blob/main/packages/core/README.md`],
  ['../../LICENSE', `${github}/blob/main/LICENSE`],
  ['../../examples/coffee-shop', `${github}/tree/main/examples/coffee-shop`],
  ['../../examples/coffee-shop/', `${github}/tree/main/examples/coffee-shop/`],
  ['#states', '#states'],
  ['./flow.png', './flow.png'],
  ['https://ag-ui.com', 'https://ag-ui.com'],
])('a link to %s in docs/concepts/flows.md leads to %s', (target, address) => {
  expect(siteAddress('docs/concepts/flows.md', target)).toBe(address)
})

test('the sidebar has the known pages in their order, then the others by title', async () => {
  const docs = `${await mkdtemp(join(tmpdir(), 'docs-'))}/`
  try {
    const pages = {
      'README.md': '# IntentFlow Docs',
      'philosophy.md': '# Philosophy',
      'concepts/registry.md': '# The Registry',
      'concepts/flows.md': '# Flows',
      'concepts/zebra.md': '# A New Page',
      'concepts/apple.md': '# Another New Page',
      'how-to/first.md': 'No heading',
      'guides/building-flows.md': '# Building Flows',
      'targets/android.md': '# Android',
      'targets/web-apps.md': '# Web Apps',
      'targets/README.md': '# Where Your Flows Can Run',
    }
    for (const [path, text] of Object.entries(pages)) {
      await mkdir(join(docs, path, '..'), { recursive: true })
      await writeFile(join(docs, path), text)
    }
    await mkdir(join(docs, 'images'))

    expect(docsSidebar(docs)).toEqual([
      {
        text: 'Introduction',
        items: [
          { text: 'IntentFlow Docs', link: '/docs/' },
          { text: 'Philosophy', link: '/docs/philosophy' },
        ],
      },
      {
        text: 'Concepts',
        items: [
          { text: 'Flows', link: '/docs/concepts/flows' },
          { text: 'The Registry', link: '/docs/concepts/registry' },
          { text: 'A New Page', link: '/docs/concepts/zebra' },
          { text: 'Another New Page', link: '/docs/concepts/apple' },
        ],
      },
      {
        text: 'Guides',
        items: [{ text: 'Building Flows', link: '/docs/guides/building-flows' }],
      },
      {
        text: 'Targets',
        items: [
          { text: 'Where Your Flows Can Run', link: '/docs/targets/' },
          { text: 'Web Apps', link: '/docs/targets/web-apps' },
          { text: 'Android', link: '/docs/targets/android' },
        ],
      },
      { text: 'How To', items: [{ text: 'first', link: '/docs/how-to/first' }] },
    ])
  } finally {
    await rm(docs, { recursive: true })
  }
})
