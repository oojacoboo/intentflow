import { parseArgs } from 'node:util'
import { environmentFile, readEnvironmentFile } from './environment-file.ts'
import { readSettings, SettingsError } from './settings.ts'
import { startMessage } from './start-message.ts'

/**
 * Answers inf/bin/start, which runs it in a container:
 *   start.ts use                  prints how the example is used: browser or mcp
 *   start.ts message --mcp <url>  prints what the developer can do now
 */
const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    mcp: { type: 'string', default: '' },
    web: { type: 'string', default: '' },
    repository: { type: 'string', default: '' },
    'docker-folder': { type: 'string', default: '' },
  },
})

try {
  const settings = readSettings(await readEnvironmentFile(environmentFile))
  if (positionals[0] === 'use') {
    console.log(settings.use)
  } else {
    console.log(
      startMessage({
        settings,
        mcpUrl: values.mcp,
        webUrl: values.web,
        repository: values.repository,
        dockerFolder: values['docker-folder'],
      }),
    )
  }
} catch (error) {
  if (!(error instanceof SettingsError)) throw error
  console.error(`${error.message}. \`make configure\` sets it.`)
  process.exitCode = 1
}
