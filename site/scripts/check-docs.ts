import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { compileSamples } from './compile.ts'
import { parseDocument, type Document, type Problem } from './document.ts'
import { checkLinks, existsExactly } from './links.ts'
import { checkRecipes, recipesOf } from './recipes.ts'
import { samplesOf } from './samples.ts'

const root = resolve(import.meta.dirname, '../..')
/** Its links are those of the site, which the site's build checks */
const homePage = 'site/index.md'
const maximumSkippedShare = 1 / 5

const read = (path: string) => readFileSync(resolve(root, path), 'utf8')

const documents = new Map<string, Document>()
function documentAt(path: string): Document {
  const document = documents.get(path) ?? parseDocument(path, read(path))
  documents.set(path, document)
  return document
}

const filter = process.argv[2] ?? ''
const paths = [
  'README.md',
  ...globSync(['docs/**/*.md', 'packages/*/README.md', 'examples/*/README.md'], {
    cwd: root,
    exclude: ['**/node_modules/**'],
  }).toSorted(),
  'site/README.md',
  homePage,
].filter((path) => path.includes(filter))
if (paths.length === 0) throw new Error(`No document has "${filter}" in its path`)

const recipes = recipesOf(read('Makefile'))
const problems: Problem[] = []
const samples = paths.map((path) => samplesOf(documentAt(path)))

for (const path of paths) {
  const document = documentAt(path)
  document.lines.forEach((text, index) => {
    if (text.includes('\u2014')) problems.push({ path, line: index + 1, message: 'has an em dash' })
  })
  problems.push(...checkRecipes(document, recipes))
  if (path !== homePage) {
    problems.push(
      ...checkLinks(
        document,
        (target) => documentAt(target).anchors,
        (target) => existsExactly(root, target),
      ),
    )
  }
}

problems.push(...samples.flatMap((found) => found.problems))
problems.push(
  ...(await compileSamples(
    root,
    samples.flatMap(({ modules }) => modules),
  )),
)

const blockCount = samples.reduce((count, found) => count + found.blockCount, 0)
const skippedCount = samples.reduce((count, found) => count + found.skippedCount, 0)

for (const path of new Set(problems.map((problem) => problem.path))) {
  const found = problems.filter((problem) => problem.path === path)
  for (const { line, message } of found.toSorted((a, b) => a.line - b.line)) {
    console.error(`${path}:${line}: ${message}`)
  }
}

console.log(
  `${paths.length} documents, ${blockCount} TypeScript samples, ${skippedCount} of them skipped, ${problems.length} problems`,
)
// Of one document the share says little
const isSkippingTooMuch = filter === '' && skippedCount > blockCount * maximumSkippedShare
if (isSkippingTooMuch) console.error('More than a fifth of the samples are skipped')
if (problems.length > 0 || isSkippingTooMuch) process.exitCode = 1
