import {
  cancel,
  type CANCEL_SYMBOL,
  confirm,
  isCancel,
  log,
  password,
  select,
  spinner,
  text,
} from '@clack/prompts'
import { defaultModels, modelChoices, type ModelChoice } from './models.ts'
import { ProgramError, setUpProgram, type ProgramSetup } from './program-setup.ts'
import { programs, type AgentProgram } from './programs.ts'
import {
  isProvider,
  keyVariables,
  providerTitles,
  valueProblem,
  type AgentName,
  type Answers,
  type ProgramName,
  type Provider,
  type Settings,
  type Use,
} from './settings.ts'

/** The questions ended without an answer to all of them, so nothing is saved */
export class Unanswered extends Error {}

export const nothingChanged = 'Nothing was changed.'
export const startsAgain = '`make configure` starts again.'

const keyPages: Record<Provider, string> = {
  anthropic: 'https://platform.claude.com/settings/keys',
  openai: 'https://platform.openai.com/api-keys',
}

async function answer<Value>(prompt: Promise<Value | typeof CANCEL_SYMBOL>): Promise<Value> {
  const value = await prompt
  if (isCancel(value)) throw new Unanswered(nothingChanged)
  return value
}

type SetUp = (program: AgentProgram) => ProgramSetup

/** Asks how to use the example, and whether to sign out a program that is not used any more */
export async function askSettings(
  settings: Settings,
  setUp: SetUp = setUpProgram,
): Promise<Answers> {
  const answers = await askUse(settings, setUp)
  const agent = answers.use === 'browser' ? answers.agent : undefined
  for (const [name, program] of Object.entries(programs)) {
    if (name !== agent) await offerSignOut(program, setUp(program))
  }
  return answers
}

/** Each question starts at the current setting */
async function askUse(settings: Settings, setUp: SetUp): Promise<Answers> {
  const use = await answer(
    select<Use>({
      message: 'Where do you want to use the example?',
      initialValue: settings.use,
      options: [
        {
          value: 'mcp',
          label: 'In My Own Agent, Through MCP',
          hint: 'Claude Code, Claude Desktop, Codex and others',
        },
        { value: 'browser', label: 'In the Browser', hint: 'the MCP server runs too' },
      ],
    }),
  )
  if (use === 'mcp') return { use }

  const agent = await answer(
    select<AgentName>({
      message: 'What should answer in the browser?',
      initialValue: settings.agent,
      options: [
        { value: 'anthropic', label: 'Claude, With an API Key' },
        { value: 'openai', label: 'OpenAI, With an API Key' },
        {
          value: 'claude-code',
          label: 'Claude Code, With My Claude Subscription (experimental; this computer only)',
        },
        {
          value: 'keywords',
          label: 'No Model, Keywords Only',
          hint: 'matched in the page, without a model; no account needed',
        },
      ],
    }),
  )
  if (isProvider(agent)) {
    const key = await askKey(agent, settings.hasKey[agent])
    const model = await askModel(agent, settings.agent === agent ? settings.model : undefined)
    return { use, agent, model, ...(key && { key }) }
  }
  if (agent !== 'keywords') await connectProgram(agent, setUp(programs[agent]))
  return { use, agent }
}

async function askKey(provider: Provider, isStored: boolean): Promise<string | undefined> {
  log.info(
    [
      `Keys are made at ${keyPages[provider]}. The key is saved in .env, which Git ignores.`,
      ...(provider === 'anthropic'
        ? [
            'Claude Max, Ultra and Team plans include monthly API credits, which have to be claimed first:',
            'https://platform.claude.com/docs/en/about-claude/api-credits-for-subscribers',
          ]
        : []),
    ].join('\n'),
  )
  const title = `${providerTitles[provider]} API Key`
  const key = await answer(
    password({
      message: isStored ? `${title} (leave it empty to keep the stored one)` : title,
      validate: (value) => {
        const typed = value?.trim()
        if (typed) return valueProblem(typed)
        return isStored ? undefined : `Paste a key, or press Ctrl+C to stop`
      },
    }),
  )
  // An empty answer is undefined at run time, whatever the type says
  const typed = (key as string | undefined)?.trim()
  if (!typed && !isStored) throw new Unanswered(`${keyVariables[provider]} is missing.`)
  return typed || undefined
}

const describePrice = ({ price, note }: ModelChoice) =>
  `$${price.input.toFixed(2)} in and $${price.output.toFixed(2)} out per million tokens${note ? `; ${note}` : ''}`

async function askModel(provider: Provider, current?: string): Promise<string> {
  const other = ''
  const choices = modelChoices[provider]
  const model = await answer(
    select<string>({
      message: 'Which model? The prices are for prompts under 100,000 tokens.',
      initialValue: current ?? defaultModels[provider],
      options: [
        ...choices.map((choice) => ({
          value: choice.id,
          label: choice.title,
          hint: describePrice(choice),
        })),
        ...(current && !choices.some(({ id }) => id === current)
          ? [{ value: current, label: current, hint: 'the current one' }]
          : []),
        { value: other, label: 'Another Model', hint: 'type its id' },
      ],
    }),
  )
  if (model !== other) return model
  const typed = await answer(
    text({
      message: 'Model ID',
      placeholder: defaultModels[provider],
      validate: (value) => (value?.trim() ? valueProblem(value.trim()) : 'Type the id of a model'),
    }),
  )
  return typed.trim()
}

/** Installs a vendor's program where it is missing, and lets the developer sign in to it */
async function connectProgram(name: ProgramName, setup: ProgramSetup): Promise<void> {
  const { title, subscription, version, signIn, terms } = programs[name]
  log.warn(
    [
      `This is for your own use on this computer, with your own ${subscription} subscription.`,
      `An app for other people needs an API key: ${terms}`,
    ].join('\n'),
  )

  if (!(await setup.isInstalled())) {
    const progress = spinner({ indicator: 'timer', cancelMessage: 'Stopped the installation' })
    progress.start(`Installing ${title} ${version} into a Docker volume`)
    // Ctrl+C under a spinner ends the process, so nothing after this line runs
    const sayGoodbye = () => cancel(`${nothingChanged} ${startsAgain}`)
    process.on('exit', sayGoodbye)
    try {
      await setup.install()
    } catch (error) {
      progress.error(`${title} was not installed`)
      throw error
    } finally {
      process.off('exit', sayGoodbye)
    }
    progress.stop(`Installed ${title} ${version}`)
  }

  if (await setup.isSignedIn()) {
    const again = await answer(
      confirm({ message: `${title} is signed in. Sign in again?`, initialValue: false }),
    )
    if (!again) return
  }

  log.step(`${title} now asks you to sign in. ${signIn.instructions}`)
  await setup.signIn()
  // The program may have left the cursor in the middle of a line
  console.log()
  if (!(await setup.isSignedIn())) {
    throw new Unanswered(`${title} is not signed in, so nothing was changed.`)
  }
  log.success(`${title} is signed in. Its sign-in stays in a Docker volume of this project.`)
}

async function offerSignOut({ title }: AgentProgram, setup: ProgramSetup): Promise<void> {
  const signIn = await findSignIn(setup)
  if (signIn === 'none') return
  const agreed = await answer(
    confirm({
      message:
        signIn === 'active'
          ? `${title} is still signed in, and you chose something else. Sign it out?`
          : `${title} cannot be started, but files of it are still there, which can hold your sign-in. Delete them?`,
      initialValue: true,
    }),
  )
  if (!agreed) return

  if (signIn === 'files') {
    if (await setup.deleteFiles()) log.success(`The files of ${title} are deleted.`)
    else warnOfFiles(title)
    return
  }
  log.step(`Signing ${title} out`)
  const { isConfirmed, isEmptied } = await setup.signOut()
  // What the program printed may end in the middle of a line
  console.log()
  if (!isEmptied || (await findSignIn(setup)) === 'active') {
    warnOfFiles(title)
  } else if (isConfirmed) {
    log.success(`${title} is signed out.`)
  } else {
    log.warn(
      [
        `The sign-in of ${title} is deleted from this project, but the program did not confirm the sign-out,`,
        'so the sign-in may still be valid at the vendor. If the program said above where to end it, do that there.',
      ].join('\n'),
    )
  }
}

function warnOfFiles(title: string): void {
  log.warn(
    `The sign-in of ${title} may still be there. \`make clean\` deletes it, with the image and all volumes.`,
  )
}

/** Of any version, so this does not ask whether the right one is installed */
async function findSignIn(setup: ProgramSetup): Promise<'active' | 'files' | 'none'> {
  try {
    return (await setup.isSignedIn()) ? 'active' : 'none'
  } catch (error) {
    // Most often it was never installed, and then nothing is there. The other answers do not need it
    if (!(error instanceof ProgramError)) throw error
    return (await setup.hasFiles()) ? 'files' : 'none'
  }
}
