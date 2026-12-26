import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { FlowError } from '@intentflow/core'
import type { AgentTurn, FlowAgent } from '@intentflow/server'
import { setUpProgram } from '../../setup/program-setup.ts'
import {
  programEnvironment,
  programPlaces,
  programs,
  type ProgramPlaces,
} from '../../setup/programs.ts'
import {
  confinedArguments,
  confinedEnvironment,
  isConfined,
  mcpConfiguration,
  readLine,
  readRefusal,
  serverName,
  type ProgramOutput,
} from './claude-code.ts'
import type { ProgramRuns } from './runs.ts'

export interface ProgramAgentOptions {
  runs: ProgramRuns
  /** The shop's MCP endpoint, as the program reaches it */
  mcpUrl: string
  /** Defaults to the one the program chooses */
  model?: string
  places?: ProgramPlaces
  timeLimitMs?: number
  maximumPrograms?: number
}

const program = programs['claude-code']
const twoMinutes = 2 * 60 * 1000
/** Until a program that was asked to stop is made to */
const patienceMs = 2000
const maximumErrorLength = 2000

const refuse = (message: string, cause?: string) =>
  new FlowError('SERVICE_UNAVAILABLE', message, {
    ...(cause !== undefined && { cause: new Error(cause) }),
  })

const notInstalled = () =>
  refuse(`${program.title} ${program.version} is not installed. Run \`make configure\`.`)
const notSignedIn = () => refuse(`${program.title} is not signed in. Run \`make configure\`.`)

/** The programs that run now, so that none outlives this process */
const running = new Set<ChildProcess>()
process.on('exit', () => {
  for (const child of running) child.kill('SIGKILL')
})

/**
 * Answers with Claude Code, signed in with the developer's own subscription
 *
 * Experimental, and for the developer's own use on their computer. Each message starts the program anew,
 * which reaches the customer's Flows through the shop's MCP endpoint. An event with consequences needs the
 * user there, whom this program cannot ask, so the customer presses that button on the page.
 */
export function programAgent({
  runs,
  mcpUrl,
  model,
  places = programPlaces,
  timeLimitMs = twoMinutes,
  maximumPrograms = 2,
}: ProgramAgentOptions): FlowAgent {
  const setup = setUpProgram(program, places)
  let programCount = 0

  async function answer(turn: AgentTurn): Promise<void> {
    if (!(await setup.isInstalled())) throw notInstalled()
    const { session, threadId } = turn
    const timeLimit = AbortSignal.timeout(timeLimitMs)
    const signal = AbortSignal.any([turn.signal, timeLimit])
    const run = runs.start({ session, threadId })
    const folder = await mkdtemp(join(tmpdir(), 'coffee-shop-'))
    try {
      // Beside the working folder, which stays empty
      const configurationFile = join(folder, 'mcp.json')
      const workingFolder = join(folder, 'work')
      await mkdir(workingFolder)
      await writeFile(configurationFile, mcpConfiguration(mcpUrl, run.token), { mode: 0o600 })
      if (signal.aborted) return
      const child = spawn(
        join(places.programs, 'bin', program.binary),
        confinedArguments(configurationFile, model),
        {
          cwd: workingFolder,
          env: { ...programEnvironment(places), ...confinedEnvironment },
          stdio: 'pipe',
        },
      )
      const outcome = await converse(child, turn, signal)
      if (turn.signal.aborted) return
      if (timeLimit.aborted) {
        throw new FlowError('TIMEOUT', 'This took too long. Please try again.', {
          cause: new Error(`${program.title} did not finish within ${timeLimitMs} ms`),
        })
      }
      await assertAnswered(outcome)
    } finally {
      run.end()
      await rm(folder, { recursive: true, force: true })
    }
  }

  async function assertAnswered({ end, isSignedOut, code, errors }: Outcome): Promise<void> {
    if (isSignedOut) throw notSignedIn()
    if (end && end.failure === undefined) return
    // It says so in its output, but a version that says it in another way would leave the developer guessing
    if (!(await setup.isSignedIn())) throw notSignedIn()
    throw refuse(
      end?.failure
        ? `${program.title} could not answer: ${end.failure.slice(0, 300)}`
        : `${program.title} stopped without an answer. Please try again.`,
      `${program.title} ended with code ${code}. ${errors}`,
    )
  }

  return {
    // The MCP server lets no program send these without a yes that this one cannot ask for
    consequentialEvents: 'never',

    async run(turn) {
      if (programCount >= maximumPrograms) {
        throw new FlowError(
          'RATE_LIMITED',
          'The shop is still answering other messages. Please try again in a moment.',
        )
      }
      programCount += 1
      try {
        await answer(turn)
      } finally {
        programCount -= 1
      }
    },
  }
}

interface Outcome {
  end?: Extract<ProgramOutput, { type: 'end' }>
  isSignedOut: boolean
  code: number | null
  errors: string
}

/** Hands the program the message, passes on what it says, and returns once it has ended */
async function converse(
  child: ReturnType<typeof spawn> & { stdin: NodeJS.WritableStream; stdout: NodeJS.ReadableStream },
  turn: AgentTurn,
  signal: AbortSignal,
): Promise<Outcome> {
  const outcome: Outcome = { isSignedOut: false, code: null, errors: '' }
  const calls = new Map<string, (output: Extract<ProgramOutput, { type: 'result' }>) => void>()
  let hasSpoken = false
  let failure: Error | undefined
  let isStopping = false

  running.add(child)
  const ended = new Promise<number | null>((resolve) => {
    child.on('error', (error) => {
      failure ??= refuse(`${program.title} could not be started.`, error.message)
      resolve(null)
    })
    child.on('close', resolve)
  }).finally(() => running.delete(child))

  let force: NodeJS.Timeout | undefined
  const stop = () => {
    if (isStopping) return
    isStopping = true
    child.kill('SIGTERM')
    force = setTimeout(() => child.kill('SIGKILL'), patienceMs)
  }
  signal.addEventListener('abort', stop, { once: true })
  if (signal.aborted) stop()

  function fail(error: Error): void {
    failure ??= error
    stop()
  }

  function pass(output: ProgramOutput): void {
    switch (output.type) {
      case 'start': {
        if (!isConfined(output)) {
          const { tools, servers } = output
          const names = [...tools, ...servers.map(({ name }) => name)].join(', ')
          fail(
            refuse(
              `${program.title} could use more than the shop's tools, so it was stopped.`,
              `It has ${names}`,
            ),
          )
        } else if (!output.servers.some(({ status }) => status !== 'failed')) {
          fail(refuse(`${program.title} did not reach the shop.`, `No server ${serverName}`))
        }
        return
      }
      case 'text':
        hasSpoken ||= output.text.trim() !== ''
        turn.write(output.text)
        return
      case 'call':
        turn
          .runTool(
            output.name,
            output.input,
            () =>
              new Promise((resolve, reject) => {
                calls.set(output.id, ({ text, isError }) =>
                  isError ? reject(readRefusal(text)) : resolve(text),
                )
              }),
          )
          // The program has read it too, and goes on by itself
          .catch(() => {})
        return
      case 'result':
        calls.get(output.id)?.(output)
        calls.delete(output.id)
        return
      case 'signedOut':
        outcome.isSignedOut = true
        return
      case 'end':
        outcome.end = output
        if (!hasSpoken && output.failure === undefined) turn.write(output.text)
        return
      default:
        output satisfies never
    }
  }

  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    if (!isStopping) for (const output of readLine(line)) pass(output)
  })
  child.stderr?.setEncoding('utf8').on('data', (text: string) => {
    outcome.errors = (outcome.errors + text).slice(-maximumErrorLength)
  })
  // One that ends early closes its input, and says why in its output
  child.stdin.on('error', () => {})
  child.stdin.end(promptFor(turn))

  outcome.code = await ended
  clearTimeout(force)
  signal.removeEventListener('abort', stop)
  for (const [id, finish] of calls) {
    finish({ type: 'result', id, text: 'It was not finished.', isError: true })
  }
  if (failure) throw failure
  return outcome
}

/**
 * The message with what it is about, as one JSON object
 *
 * Claude Code reads a file into the prompt where it finds `@` and its path, so no `@` is left.
 */
export function promptFor({
  text,
  messages,
  flows,
}: Pick<AgentTurn, 'text' | 'messages' | 'flows'>) {
  return JSON.stringify({ earlier: messages, screens: flows, message: text }).replaceAll(
    '@',
    String.raw`\u0040`,
  )
}
