import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { programAgent } from '../server/program/program-agent.ts'
import { createProgramRuns } from '../server/program/runs.ts'
import { serveCoffeeShop } from '../server/serve.ts'
import { connectToShop } from '../server/session.ts'
import { installedVersionFile } from '../setup/program-setup.ts'
import { programs, type ProgramPlaces } from '../setup/programs.ts'
import { programFolder } from './program-folder.ts'

const port = Number(process.env['PORT'])
const url = `http://127.0.0.1:${port}`
const program = programs['claude-code']
const places: ProgramPlaces = {
  programs: join(programFolder, 'programs'),
  home: join(programFolder, 'home'),
}

await rm(programFolder, { recursive: true, force: true })
await mkdir(places.home, { recursive: true })
await mkdir(join(places.programs, 'bin'), { recursive: true })
await writeFile(installedVersionFile(program, places), program.version)
const stub = fileURLToPath(new URL('../server/program/claude-stub.ts', import.meta.url))
const binary = join(places.programs, 'bin', program.binary)
await writeFile(binary, `#!/usr/bin/env node\nimport(${JSON.stringify(stub)})\n`)
await chmod(binary, 0o755)

const runs = createProgramRuns()

/** The server of the example as with Claude Code, except that a stub is started in its place */
await serveCoffeeShop({
  chosen: {
    name: 'claude-code',
    description: 'a stub that stands in for Claude Code',
    agent: programAgent({
      connect: connectToShop({ url }),
      runs,
      toolsUrl: `${url}/program-tools`,
      places,
    }),
  },
  port,
  mcpPort: Number(process.env['MCP_PORT']),
  runs,
})
