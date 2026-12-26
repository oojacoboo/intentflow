import { chmod, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

/** The .env file in the root of the repo */
export const environmentFile = fileURLToPath(new URL('../../../.env', import.meta.url))

const ownerOnly = 0o600

/** Returns the text of the file, which is empty when there is none */
export async function readEnvironmentFile(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

/** Writes the file so that only its owner can read it */
export async function writeEnvironmentFile(path: string, text: string): Promise<void> {
  // The mode of writeFile is for a new file. An existing one is closed before a key gets into it
  await chmod(path, ownerOnly).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  await writeFile(path, text, { mode: ownerOnly })
}
