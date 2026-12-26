import type { MarkdownRenderer } from 'vitepress'
import { fileOf } from '../scripts/links.ts'

const repository = 'https://github.com/oojacoboo/intentflow'

/** Turns the links that work between files on GitHub into the ones of the site */
export function rewriteLinks(markdown: MarkdownRenderer): void {
  markdown.core.ruler.push('repository_links', ({ tokens, env }) => {
    const page: unknown = env.path
    if (typeof page !== 'string') return
    const from = page.slice(page.lastIndexOf('/docs/') + 1)
    if (!from.startsWith('docs/')) return
    for (const link of tokens.flatMap(({ children }) => children ?? [])) {
      const target = link.type === 'link_open' ? link.attrGet('href') : null
      if (target !== null) link.attrSet('href', siteAddress(from, target))
    }
  })
}

/** Where a link in a page of docs/ leads on the site: to a page, or to GitHub for the rest of the repo */
export function siteAddress(from: string, target: string): string {
  if (/^([a-z][a-z\d+.-]*:|[#/])/i.test(target)) return target
  const file = fileOf(from, target)
  if (!file) return target
  const fragment = file.anchor === undefined ? '' : `#${file.anchor}`
  if (!file.path.startsWith('docs/')) {
    const view = /\.\w+$|LICENSE$|Makefile$/.test(file.path) ? 'blob' : 'tree'
    return `${repository}/${view}/main/${file.path}${fragment}`
  }
  if (file.path.endsWith('README.md')) return `/${file.path.replace(/README\.md$/, '')}${fragment}`
  if (file.path.endsWith('.md') || file.path.endsWith('/')) return `/${file.path}${fragment}`
  // An image or another file, which Vite puts among the assets
  return target
}
