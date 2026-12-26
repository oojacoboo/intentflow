import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, posix } from 'node:path'
import { test } from 'node:test'

interface Manifest {
  name: string
  description?: string
  keywords?: string[]
  license?: string
  homepage?: string
  repository?: { type: string; url: string; directory: string }
  sideEffects?: boolean
  engines?: { node?: string }
  exports: Exports
}

/** A path, or paths by entry or condition */
type Exports = string | { [key: string]: Exports }

const pathsOf = (exports: Exports): string[] =>
  typeof exports === 'string' ? [exports] : Object.values(exports).flatMap(pathsOf)

const directory = process.env.TARBALLS
assert(directory, 'TARBALLS is the folder of the packed packages')
const tar = (...options: string[]) => execFileSync('tar', options, { encoding: 'utf8' })

for (const fileName of readdirSync(directory)) {
  const tarball = join(directory, fileName)
  const files = tar('--list', '--gzip', '--file', tarball)
    .trim()
    .split('\n')
    .map((path) => path.replace(/^package\//, './'))
  const read = (path: string) =>
    tar('--extract', '--gzip', '--to-stdout', '--file', tarball, path.replace('./', 'package/'))
  const manifest = JSON.parse(read('./package.json')) as Manifest
  const { name } = manifest
  const published = pathsOf(manifest.exports)

  test(`${name} says what a registry page shows`, () => {
    const { description, keywords, license, homepage, repository, sideEffects, engines } = manifest
    assert(description)
    assert(keywords?.includes('intentflow'))
    assert.equal(license, 'MIT')
    assert.equal(homepage, 'https://intentflow.ing')
    assert.deepEqual(repository, {
      type: 'git',
      url: 'git+https://github.com/oojacoboo/intentflow.git',
      directory: name.replace('@intentflow/', 'packages/'),
    })
    assert.equal(sideEffects, false)
    assert(engines?.node)
    assert.match(read('./LICENSE'), /^MIT License/)
    assert.match(read('./README.md'), new RegExp(`^# ${name}\n`))
  })

  test(`${name} has the files its exports name`, () => {
    assert(published.some((path) => path.startsWith('./dist/')))
    assert.deepEqual(
      published.filter((path) => !files.includes(path)),
      [],
    )
  })

  test(`${name} has no file that is not part of it`, () => {
    // Source maps need the source of the entries; anything beside it is a test or a fixture
    const source = new Set<string>()
    const visit = (path: string) => {
      if (source.has(path)) return
      source.add(path)
      assert(files.includes(path), `${path} is imported and missing`)
      for (const [, imported = ''] of read(path).matchAll(/(?:from|import\()\s*'(\.[^']+)'/g)) {
        visit(`./${posix.join(posix.dirname(path), imported)}`)
      }
    }
    for (const path of published) if (path.startsWith('./src/')) visit(path)

    const expected = (path: string) =>
      ['./package.json', './README.md', './LICENSE'].includes(path) ||
      /^\.\/dist\/.+\.(js|d\.ts)(\.map)?$/.test(path) ||
      source.has(path)
    assert.deepEqual(
      files.filter((path) => !expected(path)),
      [],
    )
    assert.deepEqual(
      files.filter((path) => /\.test[.-]|fixture/.test(path)),
      [],
    )
  })
}
