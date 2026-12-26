const website = 'https://intentflow.ing'
/** Addresses that must not appear anywhere: without HTTPS, and where the site was once planned */
const forbidden = ['http://intentflow.ing', 'http://www.intentflow.ing', 'oojacoboo.github.io']

/** Files of the built site by path, with the content of those that are text */
export type SiteFiles = Map<string, string | undefined>

/** Checks what GitHub Pages will serve: dead links and anchors, previews and the domain */
export function checkPages(files: SiteFiles): string[] {
  const problems: string[] = []

  if (files.get('CNAME')?.trim() !== 'intentflow.ing')
    problems.push('CNAME: has to name intentflow.ing')
  if (!files.has('.nojekyll')) {
    problems.push('.nojekyll: is missing, so GitHub would leave out files that start with "_"')
  }

  for (const [path, content] of files) {
    if (content === undefined) continue
    for (const address of forbidden) {
      if (content.includes(address)) problems.push(`${path}: contains ${address}`)
    }
    if (path.endsWith('.html')) problems.push(...deadLinks(path, content, files))
  }
  problems.push(...badPreviews(files))
  return problems
}

const previewTags = [
  'description',
  'og:title',
  'og:description',
  'og:url',
  'og:image',
  'twitter:card',
]

/** What a search engine or a chat shows of each page */
function badPreviews(files: SiteFiles): string[] {
  const pageOf = new Map<string, string>()
  return [...files].flatMap(([path, html]) => {
    if (html === undefined || !path.endsWith('.html') || path === '404.html') return []
    const tags = metaTags(html)
    const problems = previewTags
      .filter((name) => !tags.get(name))
      .map((name) => `${path}: has no ${name}`)

    const description = tags.get('description')
    if (description) {
      const other = pageOf.get(description)
      if (other !== undefined) problems.push(`${path}: has the description of ${other}`)
      else pageOf.set(description, path)
      if (tags.has('og:description') && tags.get('og:description') !== description) {
        problems.push(`${path}: its description and og:description differ`)
      }
    }
    const address = tags.get('og:url')
    if (address && address !== addressOf(path)) problems.push(`${path}: its og:url is ${address}`)
    const image = tags.get('og:image')
    if (image && !(image.startsWith(`${website}/`) && files.has(image.slice(website.length + 1)))) {
      problems.push(`${path}: ${image} leads nowhere`)
    }
    return problems
  })
}

function metaTags(html: string): Map<string, string> {
  return new Map(
    [...html.matchAll(/<meta\b(?:[^>"]|"[^"]*")*>/g)].map(([tag]) => [
      /\s(?:name|property)="([^"]*)"/.exec(tag)?.[1] ?? '',
      /\scontent="([^"]*)"/.exec(tag)?.[1] ?? '',
    ]),
  )
}

/** Where a file of the site is served, without the .html that GitHub Pages does not need */
function addressOf(path: string): string {
  return `${website}/${path.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')}`
}

function deadLinks(path: string, html: string, files: SiteFiles): string[] {
  const page = addressOf(path)
  const targets = new Set(
    [
      ...withoutScripts(html).matchAll(/<(?:a|link|script|img)\b[^>]*?\s(?:href|src)="([^"]*)"/g),
    ].map(([, target = '']) => target.replaceAll('&amp;', '&')),
  )
  return [...targets].flatMap((target) => {
    const address = URL.parse(target, page)
    if (!address) return [`${path}: ${target} is not an address`]
    if (address.origin !== website) return []
    const file = servedFile(decodeURIComponent(address.pathname).slice(1), files)
    if (file === undefined) return [`${path}: ${target} leads nowhere`]
    const anchor = decodeURIComponent(address.hash.slice(1))
    if (anchor !== '' && file.endsWith('.html') && !hasAnchor(files.get(file) ?? '', anchor)) {
      return [`${path}: ${target} leads to an anchor that ${file} does not have`]
    }
    return []
  })
}

/** The file that GitHub Pages answers with */
export function servedFile(path: string, files: SiteFiles): string | undefined {
  const candidates =
    path === '' || path.endsWith('/')
      ? [`${path}index.html`]
      : [path, `${path}.html`, `${path}/index.html`]
  return candidates.find((candidate) => files.has(candidate))
}

function hasAnchor(html: string, anchor: string): boolean {
  const escaped = anchor.replaceAll('&', '&amp;').replaceAll('"', '&quot;')
  return html.includes(` id="${escaped}"`) || html.includes(` name="${escaped}"`)
}

/** The tags stay, for their `src` */
function withoutScripts(html: string): string {
  return html.replaceAll(/(<script\b[^>]*>)[^]*?<\/script>/g, '$1')
}
