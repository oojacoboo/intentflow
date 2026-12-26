import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'

const scope = new URL('./node_modules/@intentflow/', import.meta.url)

for (const directory of await readdir(scope)) {
  const manifest = JSON.parse(
    await readFile(new URL(`${directory}/package.json`, scope), 'utf8'),
  ) as { name: string; exports: Record<string, unknown> }
  for (const entry of Object.keys(manifest.exports)) {
    if (entry === './package.json') continue
    const specifier = manifest.name + entry.slice(1)
    test(`Node imports ${specifier} as it is published`, async () => {
      assert.match(import.meta.resolve(specifier), /\/node_modules\/@intentflow\/\w+\/dist\//)
      const loaded = (await import(specifier)) as object
      assert.notEqual(Object.keys(loaded).length, 0)
    })
  }
}
