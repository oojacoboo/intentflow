import { createAnthropic } from '@ai-sdk/anthropic'
import { createOpenAI } from '@ai-sdk/openai'
import { FlowError } from '@intentflow/core'
import type { FlowAgent } from '@intentflow/server'
import { aiSdkAgent } from '@intentflow/server/ai-sdk'
import { APICallError, RetryError, tool, type LanguageModel } from 'ai'
import * as z from 'zod'
import {
  isProvider,
  keyVariables,
  providerTitles,
  settingsFrom,
  type AgentName,
  type Provider,
} from '../setup/settings.ts'
import { defaultModels } from '../setup/models.ts'
import { describeAgent } from '../setup/start-message.ts'
import { programAgent, type ProgramAgentOptions } from './program/program-agent.ts'
import { findUsualOrder, usualOrderTool } from './usual-order.ts'

/** What answers the customer in the browser */
export interface ChosenAgent {
  name: AgentName
  /** For people, such as "Claude Opus 5.6 (claude-opus-5-6)" */
  description: string
  /** Undefined for keywords, which the Flow server matches by itself */
  agent?: FlowAgent
}

export const shopInstructions = `You work for Friendly Face, a coffee shop that takes orders for pickup. The customer is signed in.

- Amounts in Flows are in cents. Write them as dollars: 525 is $5.25.
- When the customer names a drink without a size, or asks for their usual, open the order with what you know. They can change it there.
- Write plain text without Markdown, because the chat shows it as it is.`

/**
 * Reads INTENTFLOW_AGENT, INTENTFLOW_MODEL and the key of the provider that the first one names
 *
 * `programs` is what a vendor's program needs to reach the shop.
 */
export function chooseAgent(
  environment: Record<string, string | undefined>,
  programs: Pick<ProgramAgentOptions, 'runs' | 'mcpUrl' | 'places'>,
): ChosenAgent {
  const settings = settingsFrom(environment)
  const { agent: name, model } = settings
  const chosen = { name, description: describeAgent(settings) }
  if (name === 'keywords') return chosen
  if (!isProvider(name)) return { ...chosen, agent: programAgent({ ...programs, model }) }

  const apiKey = environment[keyVariables[name]]
  if (!apiKey) return { ...chosen, agent: unavailableAgent(`${keyVariables[name]} is not set.`) }
  const modelId = model ?? defaultModels[name]
  const agent = modelAgent(providers[name](apiKey)(modelId))
  const explain = (error: unknown) => explainRefusal(error, { provider: name, modelId, apiKey })
  return { ...chosen, agent: { ...agent, run: (turn) => agent.run(turn).catch(explain) } }
}

const providers: Record<Provider, (apiKey: string) => (model: string) => LanguageModel> = {
  anthropic: (apiKey) => createAnthropic({ apiKey }),
  openai: (apiKey) => createOpenAI({ apiKey }),
}

const maximumReasonLength = 300

/**
 * Throws what the developer can do about an error of the provider
 *
 * The page of an application for other people would not name keys and models. Here the visitor is the
 * developer, who would otherwise take a wrong key for a passing fault.
 */
function explainRefusal(
  thrown: unknown,
  { provider, modelId, apiKey }: { provider: Provider; modelId: string; apiKey: string },
): never {
  const error = RetryError.isInstance(thrown) ? thrown.lastError : thrown
  if (!APICallError.isInstance(error)) throw thrown
  const title = providerTitles[provider]
  const refuse = (message: string) =>
    new FlowError('SERVICE_UNAVAILABLE', message, { cause: thrown })

  switch (error.statusCode) {
    case undefined:
      throw refuse(`${title} could not be reached. \`make tail-log\` shows why.`)
    case 401:
      throw refuse(
        `${title} did not accept the key in ${keyVariables[provider]}. Run \`make configure\`, then \`make start\`.`,
      )
    case 404:
      throw refuse(
        `${title} has no model "${modelId}" for your key. Run \`make configure\`, then \`make start\`.`,
      )
    default: {
      const reason = error.message.replaceAll(apiKey, '(your key)').slice(0, maximumReasonLength)
      throw refuse(`${title} refused the request: ${reason}`)
    }
  }
}

/** A model that works in the shop: it has the Flows, and the shop's own tool */
export const modelAgent = (model: LanguageModel): FlowAgent =>
  aiSdkAgent({
    model,
    instructions: shopInstructions,
    toolNames: [usualOrderTool.name],
    // Made for each message, so the tool looks up the customer who wrote it
    tools: ({ session }) => ({
      [usualOrderTool.name]: tool({
        description: usualOrderTool.description,
        inputSchema: z.object({}),
        execute: () => findUsualOrder(session),
      }),
    }),
  })

/** Answers every message with what the developer has to do first */
export const unavailableAgent = (problem: string): FlowAgent => ({
  run: () =>
    Promise.reject(
      new FlowError(
        'SERVICE_UNAVAILABLE',
        `Nothing can answer yet. ${problem} Run \`make configure\`, then \`make start\`.`,
      ),
    ),
})
