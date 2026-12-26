import { spawn, type StdioOptions } from 'node:child_process'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import {
  programEnvironment,
  programPlaces,
  type AgentProgram,
  type ProgramPlaces,
} from './programs.ts'

/** A vendor's program could not be installed or started. The message is for the developer */
export class ProgramError extends Error {}

export interface ProgramSetup {
  /** Whether the version this project was written for is there, and its installation went to the end */
  isInstalled: () => Promise<boolean>
  install: () => Promise<void>
  isSignedIn: () => Promise<boolean>
  /** Hands the terminal to the program until its own sign-in ends */
  signIn: () => Promise<void>
  /** Lets the program sign out, in front of the developer, and empties its home folder either way */
  signOut: () => Promise<SignOut>
  /** Whether anything is in its home folder, which may be a sign-in also when the program is gone */
  hasFiles: () => Promise<boolean>
  /** Empties its home folder. False when something could not be deleted */
  deleteFiles: () => Promise<boolean>
}

export interface SignOut {
  /** Whether the program said that it worked. If not, the vendor may still take the sign-in for valid */
  isConfirmed: boolean
  isEmptied: boolean
}

/** Holds the version once npm is done. What npm unpacks is there long before the program can run */
export const installedVersionFile = (program: AgentProgram, places: ProgramPlaces): string =>
  join(places.programs, `${program.binary}.installed`)

export function setUpProgram(
  program: AgentProgram,
  places: ProgramPlaces = programPlaces,
  timeoutMs = 30_000,
): ProgramSetup {
  const versionFile = installedVersionFile(program, places)

  /** Runs the program itself. Its output is never read here */
  const runProgram = (parameters: string[], stdio: StdioOptions, timeout?: number) =>
    run(join(places.programs, 'bin', program.binary), parameters, {
      stdio,
      cwd: places.home,
      env: {
        ...programEnvironment(places),
        ...(process.env['TERM'] && { TERM: process.env['TERM'] }),
      },
      // A program can ignore the signal it would get otherwise
      ...(timeout && { timeout, killSignal: 'SIGKILL' }),
    }).catch((error: Error) => {
      throw new ProgramError(`${program.title} could not be started: ${error.message}.`, {
        cause: error,
      })
    })

  async function deleteFiles(): Promise<boolean> {
    try {
      // The folder itself is where the volume is mounted, so it stays
      for (const name of await readdir(places.home)) {
        // The server may be running the program, which then writes there. Its last files go with the next try
        // oxlint-disable-next-line no-await-in-loop
        await rm(join(places.home, name), { recursive: true, force: true, maxRetries: 3 })
      }
      return true
    } catch {
      return false
    }
  }

  return {
    async isInstalled() {
      try {
        return (await readFile(versionFile, 'utf8')) === program.version
      } catch {
        return false
      }
    },

    async install() {
      await rm(versionFile, { force: true })
      // The whole scope, as npm also leaves its temporary folders there when it is stopped
      const scope = dirname(join(places.programs, 'lib/node_modules', program.package))
      await rm(scope, { recursive: true, force: true })
      await rm(join(places.programs, 'bin', program.binary), { force: true })
      const { code, errors } = await run('npm', installArguments(program, places), {
        stdio: ['ignore', 'ignore', 'pipe'],
        // Without the settings the image has for pnpm, which npm warns about
        env: { PATH: process.env['PATH'], HOME: process.env['HOME'] },
      })
      if (code !== 0) {
        throw new ProgramError(`npm could not install ${program.package}.\n${errors.trim()}`)
      }
      await writeFile(versionFile, program.version)
    },

    async isSignedIn() {
      const { code } = await runProgram(program.checkSignIn.arguments, 'ignore', timeoutMs)
      return code === 0
    },

    async signIn() {
      await withoutInterrupt(() => runProgram(program.signIn.arguments, 'inherit'))
    },

    signOut: () =>
      withoutInterrupt(async () => {
        // What it prints says where to end the sign-in at the vendor, when that did not work
        const isConfirmed = await runProgram(
          program.signOut.arguments,
          ['ignore', 'inherit', 'inherit'],
          timeoutMs,
        ).then(
          ({ code }) => code === 0,
          () => false,
        )
        // The program keeps the name of the account and backups of it in other files than the sign-in
        return { isConfirmed, isEmptied: await deleteFiles() }
      }),

    async hasFiles() {
      try {
        return (await readdir(places.home)).length > 0
      } catch {
        return false
      }
    },

    deleteFiles,
  }
}

/** Ctrl+C goes to both programs. It ends the vendor's, and this one then says what came of it */
async function withoutInterrupt<Result>(work: () => Promise<Result>): Promise<Result> {
  process.on('SIGINT', ignoreInterrupt)
  try {
    return await work()
  } finally {
    process.off('SIGINT', ignoreInterrupt)
  }
}

const ignoreInterrupt = () => {}

export const installArguments = (program: AgentProgram, places: ProgramPlaces): string[] => [
  'install',
  '--global',
  `--prefix=${places.programs}`,
  '--no-audit',
  '--no-fund',
  '--loglevel=error',
  ...(program.hasInstallScript ? [`--allow-scripts=${program.package}`] : []),
  `${program.package}@${program.version}`,
]

interface RunOptions {
  stdio: StdioOptions
  cwd?: string
  env: NodeJS.ProcessEnv
  timeout?: number
  killSignal?: NodeJS.Signals
}

function run(
  command: string,
  parameters: string[],
  options: RunOptions,
): Promise<{ code: number | null; errors: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, parameters, options)
    let errors = ''
    child.stderr?.setEncoding('utf8').on('data', (text: string) => (errors += text))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, errors }))
  })
}
