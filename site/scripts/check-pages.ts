import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { checkPages } from './pages.ts'

const dist = resolve(import.meta.dirname, '../dist')
if (!existsSync(dist)) throw new Error('There is no site/dist; run make build-site')

const paths = readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name).slice(dist.length + 1))
const files = new Map(
  paths.map((path) => [
    path,
    /\.(html|js|css|json|xml|txt|svg)$|^CNAME$/.test(path)
      ? readFileSync(join(dist, path), 'utf8')
      : undefined,
  ]),
)

const problems = checkPages(files)
for (const problem of problems) console.error(problem)
const pageCount = paths.filter((path) => path.endsWith('.html')).length
console.log(`${pageCount} pages, ${paths.length} files, ${problems.length} problems`)
if (problems.length > 0) process.exitCode = 1
