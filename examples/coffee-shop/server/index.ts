import { chooseAgent } from './agent.ts'
import { createProgramRuns } from './program/runs.ts'
import { serveCoffeeShop } from './serve.ts'
import { connectToShop } from './session.ts'

const { env } = process
const port = Number(env['PORT'] ?? 4101)
const mcpPort = Number(env['MCP_PORT'] ?? 4102)
const url = `http://127.0.0.1:${port}`
const runs = createProgramRuns()

// Ends the process the ordinary way, so that a program that is answering ends with it
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => process.exit())

const chosen = chooseAgent(env, {
  connect: connectToShop({ url }),
  runs,
  toolsUrl: `${url}/program-tools`,
})
await serveCoffeeShop({ chosen, port, mcpPort, runs })
