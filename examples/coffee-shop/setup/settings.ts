import { parseEnv } from 'node:util'
import { defaultModels } from './models.ts'

export const uses = ['browser', 'mcp'] as const
export const agents = ['keywords', 'anthropic', 'openai', 'claude-code'] as const

/** Where the example is used: on the shop's web page, or from an agent the developer already has */
export type Use = (typeof uses)[number]

/** What answers in the browser */
export type AgentName = (typeof agents)[number]

/** An agent that is a model of a provider, called with an API key */
export type Provider = Extract<AgentName, 'anthropic' | 'openai'>

/** An agent that is a vendor's own program, signed in with a subscription */
export type ProgramName = Extract<AgentName, 'claude-code'>

export const keyVariables = {
  anthropic: 'ANTHROPIC_API_KEY',
  openai: 'OPENAI_API_KEY',
} as const satisfies Record<Provider, string>

export const providerTitles: Record<Provider, string> = { anthropic: 'Anthropic', openai: 'OpenAI' }

export interface Settings {
  use: Use
  agent: AgentName
  /** Always set for a provider. A program chooses its own unless one is set */
  model?: string
  /** Whether there is a key, never the key itself */
  hasKey: Record<Provider, boolean>
}

export type Answers =
  | { use: 'mcp' }
  | { use: 'browser'; agent: 'keywords' | ProgramName }
  /** Without a key, the stored one stays */
  | { use: 'browser'; agent: Provider; model: string; key?: string }

type Variables = Record<string, string | undefined>

/** A setting with a value that means nothing. The message is for the developer */
export class SettingsError extends Error {}

export const isProvider = (agent: AgentName): agent is Provider => agent in keyVariables

function oneOf<const Name extends string>(
  variables: Variables,
  variable: string,
  names: readonly [Name, ...Name[]],
): Name {
  const value = variables[variable]
  if (!value) return names[0]
  const name = names.find((candidate) => candidate === value)
  if (!name) {
    throw new SettingsError(`${variable} is "${value}" in .env; it can be ${names.join(', ')}`)
  }
  return name
}

/** Reads the settings from environment variables, such as `process.env` of the server */
export function settingsFrom(variables: Variables): Settings {
  const agent = oneOf(variables, 'INTENTFLOW_AGENT', agents)
  const model =
    variables['INTENTFLOW_MODEL'] || (isProvider(agent) ? defaultModels[agent] : undefined)
  return {
    use: oneOf(variables, 'INTENTFLOW_USE', uses),
    agent,
    ...(model && { model }),
    hasKey: {
      anthropic: Boolean(variables[keyVariables.anthropic]),
      openai: Boolean(variables[keyVariables.openai]),
    },
  }
}

/** Reads the settings from the text of a .env file */
export const readSettings = (text: string): Settings => settingsFrom(parseEnv(text))

/** What the questions start from: the defaults, with the problem, when a setting is not valid */
export function currentSettings(text: string): {
  text: string
  settings: Settings
  problem?: string
} {
  try {
    return { text, settings: readSettings(text) }
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error
    const valid = setVariables(text, { INTENTFLOW_USE: undefined, INTENTFLOW_AGENT: undefined })
    return { text: valid, settings: readSettings(valid), problem: error.message }
  }
}

/** What is wrong with a key or a model id, if anything; never repeats the value */
export function valueProblem(value: string): string | undefined {
  // Quotes, `$` and `#` mean something in .env, and no key or model id has them
  return /^[\w.:/@+=~-]+$/.test(value)
    ? undefined
    : 'This has a space or a character that keys and model ids do not have'
}

const newFile = '# Written by `make configure`; .env.dist describes every variable\n'

/** Returns the text of .env with the answers in it, and every other line as it was */
export function applyAnswers(text: string, answers: Answers): string {
  const variables: Variables = { INTENTFLOW_USE: answers.use }
  if (answers.use === 'browser') {
    variables['INTENTFLOW_AGENT'] = answers.agent
    if ('model' in answers) {
      variables['INTENTFLOW_MODEL'] = answers.model
      if (answers.key) variables[keyVariables[answers.agent]] = answers.key
    } else if (parseEnv(text)['INTENTFLOW_AGENT'] !== answers.agent) {
      // It belongs to the agent that was chosen before
      variables['INTENTFLOW_MODEL'] = undefined
    }
  }
  return setVariables(text || newFile, variables)
}

/** Sets each variable where it stands, or at the end; `undefined` removes it */
function setVariables(text: string, variables: Variables): string {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()

  for (const [variable, value] of Object.entries(variables)) {
    const assignment = new RegExp(`^\\s*(?:export\\s+)?${variable}\\s*=`)
    const first = lines.findIndex((line) => assignment.test(line))
    if (value !== undefined) {
      const problem = valueProblem(value)
      if (problem) throw new SettingsError(`${variable}: ${problem}`)
      lines.splice(
        first === -1 ? lines.length : first,
        first === -1 ? 0 : 1,
        `${variable}=${value}`,
      )
    }
    // A file can assign a variable twice, and then the last one counts
    const kept = value === undefined ? -1 : lines.findIndex((line) => assignment.test(line))
    for (let index = lines.length - 1; index >= 0; index--) {
      if (index !== kept && assignment.test(lines[index] ?? '')) lines.splice(index, 1)
    }
  }
  return lines.length > 0 ? `${lines.join('\n')}\n` : ''
}
