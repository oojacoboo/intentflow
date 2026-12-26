import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  installArguments,
  installedVersionFile,
  ProgramError,
  setUpProgram,
} from './program-setup.ts'
import { programPlaces, programs, type ProgramPlaces } from './programs.ts'

const program = programs['claude-code']

/**
 * Stands in for the vendor's program: `auth login` signs in, `auth status` tells whether it did, and
 * `auth logout` leaves the files about the account, as the documentation names only the sign-in itself
 */
const stub = `#!/bin/sh
env > "$HOME/environment"
echo "$*" >> "$(dirname "$0")/calls"
sign_in="$HOME/.claude/.credentials.json"
case "$2" in
  login)
    mkdir -p "$HOME/.claude/backups"
    touch "$sign_in" "$HOME/.claude.json" "$HOME/.claude/backups/.claude.json.backup" ;;
  status) test -f "$sign_in" ;;
  logout)
    if test -f "$HOME/hangs"; then trap '' TERM; exec sleep 20; fi
    test ! -f "$HOME/cannot-sign-out" && rm "$sign_in" ;;
esac
`

let places: ProgramPlaces

async function installStub(version: string) {
  await mkdir(join(places.programs, 'bin'), { recursive: true })
  const binary = join(places.programs, 'bin', program.binary)
  await writeFile(binary, stub)
  await chmod(binary, 0o755)
  await writeFile(installedVersionFile(program, places), version)
}

/** Puts a stand-in for npm first in the PATH, which gets as far as `script` says */
async function useNpm(script: string) {
  const folder = join(places.home, '..', 'npm')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'npm'), `#!/bin/sh\n${script}\n`)
  await chmod(join(folder, 'npm'), 0o755)
  vi.stubEnv('PATH', `${folder}:${process.env['PATH']}`)
}

beforeEach(async () => {
  const folder = await mkdtemp(join(tmpdir(), 'program-setup-'))
  places = { programs: join(folder, 'programs'), home: join(folder, 'home') }
  await mkdir(places.home)
})

afterEach(async () => {
  vi.unstubAllEnvs()
  await rm(join(places.home, '..'), { recursive: true })
})

describe('setUpProgram', () => {
  it('takes only the version it was written for as installed', async () => {
    const setup = setUpProgram(program, places)
    expect(await setup.isInstalled()).toBe(false)
    await installStub('0.0.1')
    expect(await setup.isInstalled()).toBe(false)
    await installStub(program.version)
    expect(await setup.isInstalled()).toBe(true)
  })

  it('starts over after an installation that did not end', async () => {
    const setup = setUpProgram(program, places)
    const packageFolder = join(places.programs, 'lib/node_modules', program.package)
    const manifest = JSON.stringify({ version: program.version })
    const unpack = `mkdir -p '${packageFolder}' && echo '${manifest}' > '${packageFolder}/package.json'`

    await installStub(program.version)
    await useNpm(`${unpack}; echo 'no space left' >&2; exit 1`)
    await expect(setup.install()).rejects.toThrow(
      new ProgramError(`npm could not install ${program.package}.\nno space left`),
    )
    expect(await setup.isInstalled()).toBe(false)

    await useNpm(`test ! -e '${packageFolder}' && ${unpack}`)
    await setup.install()
    expect(await setup.isInstalled()).toBe(true)
  })

  it('says so when the program is not there to be started', async () => {
    await expect(setUpProgram(program, places).isSignedIn()).rejects.toThrow(
      /^Claude Code could not be started: spawn .*ENOENT\.$/,
    )
  })

  it('leaves the sign-in to the program and asks it whether it worked', async () => {
    await installStub(program.version)
    const setup = setUpProgram(program, places)
    expect(await setup.isSignedIn()).toBe(false)
    await setup.signIn()
    expect(await setup.isSignedIn()).toBe(true)
  })

  it('has the program sign out, and leaves nothing in its home folder', async () => {
    await installStub(program.version)
    const setup = setUpProgram(program, places)
    await setup.signIn()
    expect(await setup.hasFiles()).toBe(true)
    expect(await setup.signOut()).toEqual({ isConfirmed: true, isEmptied: true })
    expect(await setup.hasFiles()).toBe(false)

    expect(await readdir(places.home)).toEqual([])
    const calls = await readFile(join(places.programs, 'bin', 'calls'), 'utf8')
    expect(calls).toBe('auth login --claudeai\nauth logout\n')
    expect(await setup.isSignedIn()).toBe(false)
    expect(await setup.isInstalled()).toBe(true)
  })

  it('leaves no sign-in when the program could not sign out', async () => {
    await installStub(program.version)
    const setup = setUpProgram(program, places)
    await setup.signIn()
    await writeFile(join(places.home, 'cannot-sign-out'), '')
    expect(await setup.signOut()).toEqual({ isConfirmed: false, isEmptied: true })
    expect(await readdir(places.home)).toEqual([])
    expect(await setup.isSignedIn()).toBe(false)
  })

  it('ends a program that does not end by itself and ignores the first signal', async () => {
    await installStub(program.version)
    const setup = setUpProgram(program, places, 300)
    await setup.signIn()
    await writeFile(join(places.home, 'hangs'), '')
    expect(await setup.signOut()).toEqual({ isConfirmed: false, isEmptied: true })
    expect(await readdir(places.home)).toEqual([])
  })

  it('says so when a file cannot be deleted', async () => {
    await installStub(program.version)
    const setup = setUpProgram(program, places)
    await setup.signIn()
    const locked = join(places.home, 'locked')
    await mkdir(locked)
    await writeFile(join(locked, 'file'), '')
    await chmod(locked, 0o500)
    expect(await setup.signOut()).toEqual({ isConfirmed: true, isEmptied: false })
    await chmod(locked, 0o700)
  })

  it('is not ended itself by a Ctrl+C during the sign-out', async () => {
    await installStub(program.version)
    const setup = setUpProgram(program, places)
    const before = process.listenerCount('SIGINT')
    const signingOut = setup.signOut()
    expect(process.listenerCount('SIGINT')).toBe(before + 1)
    await signingOut
    expect(process.listenerCount('SIGINT')).toBe(before)
  })

  it('keeps the keys of the developer away from the program', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'not-a-real-key')
    await installStub(program.version)
    await setUpProgram(program, places).isSignedIn()

    const environment = await readFile(join(places.home, 'environment'), 'utf8')
    expect(environment).toContain(`HOME=${places.home}\n`)
    expect(environment).not.toContain('ANTHROPIC_API_KEY')
  })
})

describe('installArguments', () => {
  it('installs an exact version into the volume', () => {
    expect(installArguments(program, programPlaces)).toEqual([
      'install',
      '--global',
      '--prefix=/agent-cli',
      '--no-audit',
      '--no-fund',
      '--loglevel=error',
      '--allow-scripts=@anthropic-ai/claude-code',
      `@anthropic-ai/claude-code@${program.version}`,
    ])
  })
})
