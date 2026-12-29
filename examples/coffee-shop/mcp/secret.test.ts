import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { readSecret, secretFile } from './secret.ts'

const other = 'made by another process of the shop'

let folder: string
let file: string
beforeEach(async () => {
  vi.stubEnv('MCP_SECRET', '')
  folder = await mkdtemp(join(tmpdir(), 'secret-'))
  file = join(folder, '.env.mcp')
})
afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(folder, { recursive: true })
})

test('the first process makes the file for its owner alone, and the next one reads it', async () => {
  const secret = await readSecret(file)
  expect(Buffer.byteLength(secret!)).toBeGreaterThanOrEqual(32)
  expect(await readFile(file, 'utf8')).toBe(`MCP_SECRET=${secret}\n`)
  expect((await stat(file)).mode & 0o777).toBe(0o600)
  expect(await readSecret(file)).toBe(secret)
})

// Looks at the path only, as the file itself belongs to whoever runs the shop here
test('the file of the shop is the one in the root of the repo that Git ignores', async () => {
  const root = dirname(secretFile)
  expect(await readdir(root)).toContain('pnpm-workspace.yaml')
  const ignored = await readFile(join(root, '.gitignore'), 'utf8')
  expect(ignored.split('\n')).toContain(basename(secretFile))
})

test('MCP_SECRET goes before the file, and makes none', async () => {
  vi.stubEnv('MCP_SECRET', other)
  expect(await readSecret(file)).toBe(other)
  await expect(stat(file)).rejects.toThrow('ENOENT')
})

test('those that start at the same moment have the same one', async () => {
  const secrets = await Promise.all(Array.from({ length: 20 }, () => readSecret(file)))
  expect(new Set(secrets).size).toBe(1)
  expect(await readFile(file, 'utf8')).toBe(`MCP_SECRET=${secrets[0]}\n`)
})

test('a file that another process is about to write is waited for', async () => {
  await writeFile(file, '')
  const reading = readSecret(file)
  await wait(50)
  await writeFile(file, `MCP_SECRET=${other}\n`)
  expect(await reading).toBe(other)
})

describe('goes on without one, and says why in one line that holds no secret', () => {
  test.each([
    ['an empty file', ''],
    ['a short secret', 'MCP_SECRET=too-short\n'],
    ['something else in the file', 'OTHER=1\n'],
  ])('%s', async (_name, text) => {
    const log = vi.spyOn(console, 'error').mockReturnValue()
    await writeFile(file, text)
    expect(await readSecret(file)).toBeUndefined()
    expect(log.mock.calls).toEqual([
      [
        `This MCP server shares no secret with the others of the shop, so a card may be refused. ${file} holds no MCP_SECRET of at least 32 bytes. Delete it, and the next start makes a new one.`,
      ],
    ])
    expect(await readFile(file, 'utf8')).toBe(text)
  })

  test.each([
    ['a file that cannot be written', () => join(folder, 'missing', '.env.mcp'), 'ENOENT'],
    ['a file that cannot be read', () => folder, 'EISDIR'],
  ])('%s', async (_name, path, code) => {
    const log = vi.spyOn(console, 'error').mockReturnValue()
    expect(await readSecret(path())).toBeUndefined()
    expect(log.mock.calls).toEqual([[expect.stringMatching(new RegExp(`${code}[^\\n]*$`))]])
  })
})
