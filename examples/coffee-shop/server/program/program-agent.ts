import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { FlowError } from '@intentflow/core'
import type { AgentToolResult } from '@intentflow/core/runtime'
import type { ModelAgent, ModelStep, StepMessage } from '@intentflow/server'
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
  serverName,
  type ProgramOutput,
} from './claude-code.ts'
import type { ConnectToShop } from '../session.ts'
import { findUsualOrder, usualOrderTool } from '../usual-order.ts'
import type { ProgramRuns } from './runs.ts'

export interface ProgramAgentOptions {
  connect: ConnectToShop
  runs: ProgramRuns
  /** Where the program gets its tools, as it reaches it */
  toolsUrl: string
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

const refuse = (message: string, cause?: string | Error) =>
  new FlowError('SERVICE_UNAVAILABLE', message, {
    ...(cause !== undefined && { cause: typeof cause === 'string' ? new Error(cause) : cause }),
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
 * Experimental, and for the developer's own use on their computer. The program runs its own loop, and the
 * Flows are in the page. So the first call of a tool of the page ends the run, and the next request brings the
 * result. When that shows the user a Flow, the Flow is the answer: the program would be started once more only
 * for a closing sentence. So there is no such sentence, and a message that asks for two things gets the first.
 * After any other result the program starts anew, to say what happened.
 */
export function programAgent({
  connect,
  runs,
  toolsUrl,
  model,
  places = programPlaces,
  timeLimitMs = twoMinutes,
  maximumPrograms = 2,
}: ProgramAgentOptions): ModelAgent {
  const setup = setUpProgram(program, places)
  let programCount = 0

  async function answer(step: ModelStep): Promise<void> {
    if (!(await setup.isInstalled())) throw notInstalled()
    const { session, tools } = step
    const shop = connect(session)
    const timeLimit = AbortSignal.timeout(timeLimitMs)
    const signal = AbortSignal.any([step.signal, timeLimit])
    const run = runs.start({ tools, findUsualOrder: () => findUsualOrder(shop, { signal }) })
    const folder = await mkdtemp(join(tmpdir(), 'coffee-shop-'))
    try {
      // Beside the working folder, which stays empty
      const configurationFile = join(folder, 'mcp.json')
      const workingFolder = join(folder, 'work')
      await mkdir(workingFolder)
      await writeFile(configurationFile, mcpConfiguration(toolsUrl, run.token), { mode: 0o600 })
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
      const outcome = await converse(child, step, signal)
      if (step.signal.aborted || outcome.hasCalledPage) return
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
    async run(step) {
      if (hasShownFlow(step)) return
      if (programCount >= maximumPrograms) {
        throw new FlowError(
          'RATE_LIMITED',
          'The shop is still answering other messages. Please try again in a moment.',
        )
      }
      programCount += 1
      try {
        await answer(step)
      } finally {
        programCount -= 1
      }
    },
  }
}

const shownStatuses: readonly unknown[] = ['open', 'waiting', 'finished']

/** Whether the latest step is a call of a tool of the page that went ahead, with its Flow now in front of the user */
function hasShownFlow({ messages, tools }: Pick<ModelStep, 'messages' | 'tools'>): boolean {
  const latest = messages.at(-1)
  if (latest?.role !== 'tool' || !tools.some(({ name }) => name === latest.toolName)) return false
  // What a client sends as a result can be anything
  const { flow, error } = (latest.result ?? {}) as Partial<AgentToolResult>
  // A refused call can bring the Flow too, as it was before
  return error === undefined && shownStatuses.includes(flow?.status)
}

interface Outcome {
  /** Whether a call went to the page, which ends the run */
  hasCalledPage: boolean
  end?: Extract<ProgramOutput, { type: 'end' }>
  isSignedOut: boolean
  code: number | null
  errors: string
}

/** Hands the program the message, passes on what it says, and returns once it has ended */
async function converse(
  child: ReturnType<typeof spawn> & { stdin: NodeJS.WritableStream; stdout: NodeJS.ReadableStream },
  step: ModelStep,
  signal: AbortSignal,
): Promise<Outcome> {
  const outcome: Outcome = { hasCalledPage: false, isSignedOut: false, code: null, errors: '' }
  /** Its own calls that have no result yet, by their id */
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

  /** The program has the result already, and goes on by itself */
  function showOwnCall({ id, name, input }: Extract<ProgramOutput, { type: 'call' }>): void {
    const result = new Promise((resolve, reject) => {
      calls.set(id, ({ text, isError }) => {
        if (isError) {
          reject(new FlowError('SERVICE_UNAVAILABLE', text))
          return
        }
        try {
          resolve(JSON.parse(text))
        } catch (cause) {
          // The program words a result as it likes, and shortens a long one
          reject(refuse('The usual order could not be read.', cause as Error))
        }
      })
    })
    step.runTool(name, input, () => result).catch(() => {})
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
        step.write(output.text)
        return
      case 'call':
        if (step.tools.some(({ name }) => name === output.name)) {
          step.call(output.name, output.input)
          outcome.hasCalledPage = true
          // It would go on without the result. What it called besides, it calls again when it has read this one
          stop()
        } else if (output.name === usualOrderTool.name) {
          showOwnCall(output)
        }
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
        if (!hasSpoken && output.failure === undefined) step.write(output.text)
        return
      default:
        output satisfies never
    }
  }

  const lines = createInterface({ input: child.stdout })
  lines.on('line', (line) => {
    for (const output of readLine(line)) if (!isStopping) pass(output)
  })
  child.stderr?.setEncoding('utf8').on('data', (text: string) => {
    outcome.errors = (outcome.errors + text).slice(-maximumErrorLength)
  })
  // One that ends early closes its input, and says why in its output
  child.stdin.on('error', () => {})
  child.stdin.end(promptFor(step))

  outcome.code = await ended
  clearTimeout(force)
  signal.removeEventListener('abort', stop)
  if (failure) throw failure
  return outcome
}

/**
 * The message with what it is about, as one JSON object
 *
 * Claude Code reads a file into the prompt where it finds `@` and its path, so no `@` is left.
 */
export function promptFor({ messages, flows }: Pick<ModelStep, 'messages' | 'flows'>): string {
  const position = messages.findLastIndex(({ role }) => role === 'user')
  const asked = messages[position]
  const input = {
    earlier: messages.slice(0, position),
    screens: flows,
    message: asked?.role === 'user' ? asked.content : '',
    steps: stepsOf(messages.slice(position + 1)),
  }
  return JSON.stringify(input).replaceAll('@', String.raw`\u0040`)
}

/** What was said and called for the message so far, each call with its result */
function stepsOf(messages: readonly StepMessage[]) {
  const results = new Map(
    messages.flatMap((message) =>
      message.role === 'tool' ? [[message.toolCallId, message.result] as const] : [],
    ),
  )
  return messages.flatMap((message) => {
    if (message.role !== 'assistant') return []
    const { content, toolCalls = [] } = message
    return [
      ...(content === '' ? [] : [{ said: content }]),
      ...toolCalls.map(({ id, name, input }) => ({
        tool: name,
        input,
        result: results.get(id),
      })),
    ]
  })
}
