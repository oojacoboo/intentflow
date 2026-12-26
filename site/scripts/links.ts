import { readdirSync, statSync } from 'node:fs'
import { join, posix } from 'node:path'
import type { Document, Problem } from './document.ts'

const repository = 'https://github.com/oojacoboo/intentflow/'
const website = 'https://intentflow.ing/'

/** Checks the links to other files of the repo, and the anchors in them */
export function checkLinks(
  document: Document,
  anchorsOf: (path: string) => Set<string> | undefined,
  exists: (path: string) => boolean,
): Problem[] {
  return document.links.flatMap(({ target, line }) => {
    const message = problemOf(document.path, target, anchorsOf, exists)
    return message === undefined ? [] : [{ path: document.path, line, message }]
  })
}

function problemOf(
  from: string,
  target: string,
  anchorsOf: (path: string) => Set<string> | undefined,
  exists: (path: string) => boolean,
): string | undefined {
  if (/^http:\/\/(www\.)?intentflow\.ing/.test(target)) return `${target} has to use https`
  if (target.startsWith('/')) return `${target} is not relative, so it does not work on GitHub`
  const link = fileOf(from, target)
  if (!link) return undefined
  const { path, anchor } = link
  if (path.startsWith('..')) return `${target} leads out of the repo`
  if (!exists(path)) return `${target} leads to ${path}, which does not exist`
  if (anchor && path.endsWith('.md') && !anchorsOf(path)?.has(anchor)) {
    return `${target} leads to #${anchor}, which ${path} does not have`
  }
  return undefined
}

/** The file of the repo that a link leads to, if it leads to one */
export function fileOf(
  from: string,
  target: string,
): { path: string; anchor: string | undefined } | undefined {
  const [address = '', fragment] = target.split('#')
  const anchor = fragment === undefined ? undefined : decodeURIComponent(fragment)
  const [, main] = /^(?:blob|tree)\/main\/(.*)$/.exec(address.replace(repository, '')) ?? []
  if (address.startsWith(repository)) {
    return main === undefined ? undefined : { path: posix.normalize(decodeURI(main)), anchor }
  }
  if (address.startsWith(`${website}docs/`)) {
    const page = address.slice(website.length)
    return { path: page.endsWith('/') ? `${page}README.md` : `${page}.md`, anchor }
  }
  if (/^[a-z][a-z\d+.-]*:|^\/\//i.test(address)) return undefined
  if (address === '') return { path: from, anchor }
  const path = decodeURI(address.replace(/\?.*$/, ''))
  return { path: posix.join(posix.dirname(from), path), anchor }
}

/** Whether a path exists with exactly this spelling, which GitHub needs and a Mac does not */
export function existsExactly(root: string, path: string): boolean {
  const names = posix
    .normalize(path)
    .split('/')
    .filter((name) => name !== '' && name !== '.')
  let folder = root
  for (const name of names) {
    if (!statSync(folder).isDirectory() || !readdirSync(folder).includes(name)) return false
    folder = join(folder, name)
  }
  return true
}
