import { modelAgent } from '../server/agent.ts'
import { scriptedModel } from '../server/scripted-model.ts'
import { serveCoffeeShop } from '../server/serve.ts'

/** The server of the example as with an API key, except that no provider is called */
await serveCoffeeShop({
  chosen: {
    name: 'anthropic',
    description: 'a script that stands in for a model',
    // Slow enough to see the answer grow
    agent: modelAgent(scriptedModel(30)),
  },
  port: Number(process.env['PORT']),
  mcpPort: Number(process.env['MCP_PORT']),
})
