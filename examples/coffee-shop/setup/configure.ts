import { cancel, intro, log, outro } from '@clack/prompts'
import { readEnvironmentFile, writeEnvironmentFile } from './environment-file.ts'
import { ProgramError } from './program-setup.ts'
import { applyAnswers, currentSettings, type Settings } from './settings.ts'
import { askSettings, nothingChanged, startsAgain, Unanswered } from './wizard.ts'

export interface Terminal {
  isInputTerminal: boolean
  isOutputTerminal: boolean
  /** The variable `CI` */
  ci?: string | undefined
}

/** The questions need somebody to answer them */
export const canAsk = ({ isInputTerminal, isOutputTerminal, ci }: Terminal): boolean =>
  isInputTerminal && isOutputTerminal && !ci

export const skipped =
  'Skipped the setup questions, as nobody can answer them here. Run `make configure` in a terminal.'

export interface ConfigureOptions {
  /** The .env file to save the answers in */
  path: string
  ask?: typeof askSettings
}

/** Asks how to use the example and saves the answers */
export async function configure({ path, ask = askSettings }: ConfigureOptions): Promise<void> {
  intro('IntentFlow Example Setup')
  const { text, settings, problem } = currentSettings(await readEnvironmentFile(path))
  if (problem) log.warn(`${problem}. The questions start from the defaults.`)

  let answers
  try {
    answers = await ask(settings)
  } catch (error) {
    if (error instanceof Unanswered) {
      cancel(`${error.message} ${startsAgain}`)
      return
    }
    if (!(error instanceof ProgramError)) throw error
    log.error(error.message)
    cancel(`${nothingChanged} ${startsAgain}`)
    process.exitCode = 1
    return
  }
  await writeEnvironmentFile(path, applyAnswers(text, answers))
  outro(
    `Saved in .env. Next: \`make start\`, which ${nextStep[answers.use]}. \`make configure\` changes it.`,
  )
}

const nextStep: Record<Settings['use'], string> = {
  mcp: 'prints how to connect your agent',
  browser: 'prints the link',
}
