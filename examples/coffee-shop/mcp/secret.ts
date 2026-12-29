import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'

/**
 * The file .env.mcp in the root of the repo
 *
 * The dev servers of Vite and VitePress refuse to serve a file whose name starts with `.env.`, and serve most others.
 */
export const secretFile = fileURLToPath(new URL('../../../.env.mcp', import.meta.url))

/** What createMcpServer asks for */
const minimumBytes = 32

/**
 * Returns what every MCP process of the shop signs with: `MCP_SECRET`, or what the file holds
 *
 * An agent can start the stdio command twice and send a press in a card to the other process than the one that made the
 * card. The first process makes the file. Undefined when there is no using it, and then a card works only in the process
 * that made it.
 */
export async function readSecret(file = secretFile): Promise<string | undefined> {
  const given = process.env['MCP_SECRET']
  if (given) return given
  try {
    return await readOrMake(file)
  } catch (error) {
    // On stderr, because stdout carries the protocol over stdio
    console.error(
      `This MCP server shares no secret with the others of the shop, so a card may be refused. ${(error as Error).message}`,
    )
    return undefined
  }
}

async function readOrMake(file: string): Promise<string> {
  try {
    return await readKept(file)
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error
  }
  const secret = randomBytes(minimumBytes).toString('base64url')
  try {
    // `wx` fails when the file is there, so of two processes that start together one makes it and the other reads it
    await writeFile(file, `MCP_SECRET=${secret}\n`, { flag: 'wx', mode: 0o600 })
    return secret
  } catch (error) {
    if (!hasCode(error, 'EEXIST')) throw error
  }
  return readKept(file)
}

async function readKept(file: string): Promise<string> {
  let text = await readFile(file, 'utf8')
  // Empty between the moment another process creates it and the moment it writes
  for (let tries = 0; text === '' && tries < 50; tries++) {
    // oxlint-disable-next-line no-await-in-loop
    await wait(20)
    // oxlint-disable-next-line no-await-in-loop
    text = await readFile(file, 'utf8')
  }
  const secret = parseEnv(text)['MCP_SECRET'] ?? ''
  if (Buffer.byteLength(secret) < minimumBytes) {
    throw new Error(
      `${file} holds no MCP_SECRET of at least ${minimumBytes} bytes. Delete it, and the next start makes a new one.`,
    )
  }
  return secret
}

const hasCode = (error: unknown, code: string) => (error as NodeJS.ErrnoException).code === code
