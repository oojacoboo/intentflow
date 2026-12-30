import { readdirSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { DefaultTheme } from 'vitepress'
import { titleOf } from '../scripts/document.ts'

/** Known pages come first and in this order; the rest follow by title */
const order: Record<string, string[]> = {
  '': ['README', 'getting-started', 'philosophy'],
  concepts: ['intents', 'flows', 'state-and-events', 'registry', 'rendering'],
  guides: [
    'building-flows',
    'your-api',
    'ai-orchestration',
    'agents',
    'mcp-integration',
    'testing',
    'react-native-and-native-apps',
    'deployment',
  ],
  targets: ['web-apps', 'mcp-hosts', 'siri-and-app-intents', 'android'],
  protocol: ['overview', 'transport', 'errors'],
  reference: ['packages', 'deferred'],
}
const folders = ['concepts', 'guides', 'targets', 'protocol', 'reference']

/** One group for the pages directly in the folder, and one for each folder in it */
export function docsSidebar(docs: string): DefaultTheme.SidebarItem[] {
  const found = readdirSync(docs, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
  return [
    { text: 'Introduction', items: pagesIn(docs, '') },
    ...sorted(found, folders).map((folder) => ({
      text: titleCase(folder),
      items: pagesIn(docs, folder),
    })),
  ].filter(({ items }) => items.length > 0)
}

function pagesIn(docs: string, folder: string): DefaultTheme.SidebarItem[] {
  const pages = readdirSync(join(docs, folder))
    .filter((name) => name.endsWith('.md'))
    .map((file) => {
      const name = basename(file, '.md')
      return { name, title: titleOf(readFileSync(join(docs, folder, file), 'utf8')) ?? name }
    })
    .toSorted((a, b) => a.title.localeCompare(b.title))
  const names = sorted(
    pages.map(({ name }) => name),
    ['README', ...(order[folder] ?? [])],
  )
  const prefix = folder === '' ? '/docs/' : `/docs/${folder}/`
  return names.map((name) => ({
    text: pages.find((page) => page.name === name)?.title,
    link: name === 'README' ? prefix : `${prefix}${name}`,
  }))
}

/** The known names first, and the others in the order they came in */
function sorted(names: string[], known: string[]): string[] {
  const position = (name: string) => (known.includes(name) ? known.indexOf(name) : known.length)
  return names.toSorted((a, b) => position(a) - position(b))
}

function titleCase(folder: string): string {
  return folder.replaceAll('-', ' ').replaceAll(/\b\w/g, (letter) => letter.toUpperCase())
}
