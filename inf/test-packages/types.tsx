/**
 * What the published types accept and refuse; compiled, never run
 *
 * Each `@ts-expect-error` fails when a type has silently become `any`.
 */
import {
  FlowError,
  parseClientEvent,
  type FlowContext,
  type FlowEvent,
  type FlowProps,
  type SeenInstance,
} from '@intentflow/core'
import { createMcpServer } from '@intentflow/mcp'
import { mountFlowView } from '@intentflow/mcp/view'
import {
  createAgUiClient,
  createClientRegistry,
  FlowHost,
  IntentFlowProvider,
  useFlowDispatch,
  useFlowProps,
  useFlowState,
  type ToolCall,
} from '@intentflow/react'
import { createTestClient, FlowTestProvider } from '@intentflow/react/testing'
import {
  createAgentHandler,
  createFlowServer,
  createLocalAgent,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  hasConsequences,
  hybridMatcher,
  keywordMatcher,
  openingHasConsequences,
  type FlowAgent,
  type FlowOutput,
  type WatchedOutput,
} from '@intentflow/server'
import { flowsToA2uiCatalog } from '@intentflow/server/a2ui'
import { aiSdkAgent, aiSdkEmbed, llmMatcher, type ToolAsker } from '@intentflow/server/ai-sdk'
import { Button, createTheme, FlowContainer, Stack, Text } from '@intentflow/ui'
import { tool, type EmbeddingModel, type LanguageModel } from 'ai'
import * as z from 'zod'
import { createShop } from './flow-server.ts'
import { orderFlow } from './order-flow.ts'

type OrderFlow = typeof orderFlow

// @intentflow/core
export const orderProps: FlowProps<OrderFlow> = { drink: 'latte', price: 4.5 }
// @ts-expect-error The price is a number
export const wrongProps: FlowProps<OrderFlow> = { drink: 'latte', price: '4.5' }
export const event: FlowEvent<OrderFlow> = { type: 'SELECT_SIZE', size: 'large' }
// @ts-expect-error Only the server raises it
export const internalEvent: FlowEvent<OrderFlow> = { type: 'SUCCESS', orderId: 'A7' }
export const orderId = (context: FlowContext<OrderFlow>): string | null => context.orderId
export const intentId: 'order.place' = orderFlow.intentId
export const parsed = parseClientEvent(orderFlow, event)
// @ts-expect-error Not an error code
export const wrongCode = new FlowError('NO_SUCH_CODE', 'Nothing')

// @intentflow/server
defineIntent({ flow: orderFlow, examples: ['Order a latte'] })
defineHydrator({
  flow: orderFlow,
  hydrate: ({ entities }) => {
    const drink: 'latte' | 'mocha' | undefined = entities.drink
    return {
      drink: drink ?? 'latte',
      // @ts-expect-error Not an entity of the Flow
      price: entities.price,
    }
  },
})
// @ts-expect-error The price is missing
defineHydrator({ flow: orderFlow, hydrate: () => ({ drink: 'latte' }) })
defineEventHandlers({
  flow: orderFlow,
  handlers: {
    SELECT_SIZE: ({ event: { size }, props: { price } }) => ({
      props: { price: size === 'large' ? price + 1 : price },
    }),
    CONFIRM: ({ idempotencyKey }) => ({ event: { type: 'SUCCESS', orderId: idempotencyKey } }),
  },
})
defineEventHandlers({
  flow: orderFlow,
  // @ts-expect-error The order id is missing
  handlers: { CONFIRM: () => ({ event: { type: 'SUCCESS' } }) },
})
const flows = createShop()
export const handler: (request: Request) => Promise<Response> = createAgentHandler(flows)
export const matcher = (model: LanguageModel) =>
  hybridMatcher({ fast: keywordMatcher(), slow: llmMatcher({ model }) })
export const embed = (model: EmbeddingModel) => aiSdkEmbed(model)
export const agent = (model: LanguageModel): FlowAgent =>
  aiSdkAgent({
    model,
    tools: {
      search: tool({
        inputSchema: z.object({ query: z.string() }),
        execute: ({ query }) => query.length,
      }),
    },
  })
// @ts-expect-error Not when an agent may act
aiSdkAgent({ model: 'any', consequentialEvents: 'sometimes' })
export const askerAgent = (model: LanguageModel): FlowAgent =>
  aiSdkAgent({
    model,
    toolNames: ['who_am_i'],
    tools: ({ session, threadId }: ToolAsker) => ({
      who_am_i: tool({
        inputSchema: z.object({}),
        execute: () => ({ userId: session.userId, threadId }),
      }),
    }),
  })
export const ownAgent: FlowAgent = {
  async run({ tools, write, signal }) {
    const result = await tools[0]?.execute({ drink: 'latte' })
    const status: 'open' | 'waiting' | 'finished' | 'closed' | undefined = result?.flow?.status
    if (!signal.aborted) write(status ?? 'Nothing')
    // @ts-expect-error Text only
    write(1)
  },
}
export const agentServer = createFlowServer({ registry: flows.registry, agent: ownAgent })
export const actsAtOnce: boolean = openingHasConsequences(flows.registry, {
  intentId: 'order.place',
})
export const watched: AsyncIterable<WatchedOutput> = agentServer.watch({
  threadId: 'a',
  session: {},
})
export const isHeldBack = async (instanceId: string): Promise<boolean> => {
  const snapshot = await flows.get({ instanceId, session: {} })
  return hasConsequences(flows, { snapshot, event, session: {} })
}
export const confirmSeen = (instanceId: string, seen: SeenInstance): AsyncIterable<FlowOutput> =>
  flows.send({ instanceId, event, eventId: 'event-1', session: {}, threadId: 'a', ...seen })
export const catalog = flowsToA2uiCatalog(flows.registry, 'https://example.com/catalog')

// @intentflow/react, @intentflow/react/testing and @intentflow/ui
export const theme = createTheme({ colors: { brand: '#0d9488' } })

function PlaceOrder() {
  const props = useFlowProps<OrderFlow>()
  const { context, matches, can } = useFlowState<OrderFlow>()
  const dispatch = useFlowDispatch<OrderFlow>()
  // @ts-expect-error Not a state of the machine
  matches('shipped')
  // @ts-expect-error The size is missing
  void dispatch('SELECT_SIZE')
  // @ts-expect-error Not a size
  void dispatch({ type: 'SELECT_SIZE', size: 'huge' })
  // @ts-expect-error Only the server raises it
  void dispatch({ type: 'SUCCESS', orderId: 'A7' })
  return (
    <Stack gap="$2">
      <Text variant="heading">
        {props.drink} ({context.size}){/* @ts-expect-error Not a prop of the Flow */}
        {props.quantity}
      </Text>
      <Button onPress={() => void dispatch({ type: 'SELECT_SIZE', size: 'large' })}>Large</Button>
      <Button
        disabled={matches('done') || !can('CONFIRM')}
        onPress={() => void dispatch('CONFIRM')}
      >
        Place Order
      </Button>
      {/* @ts-expect-error Not a token of the theme */}
      <Stack gap="$gigantic" />
    </Stack>
  )
}

const registry = createClientRegistry({ 'order.place': PlaceOrder })
const client = createAgUiClient({ agent: createLocalAgent(flows), flows: [orderFlow] })

export const app = (
  <IntentFlowProvider client={client} registry={registry} platform="web">
    <FlowHost container={FlowContainer} />
  </IntentFlowProvider>
)
export const toolCalls: ToolCall[] = client.getState().toolCalls
export const isAnswering: boolean = client.getState().isAnswering
export const stop: () => Promise<void> = client.stop
export const testClient = createTestClient({ flow: orderFlow, props: orderProps })
export const testApp = (
  <FlowTestProvider
    flow={orderFlow}
    props={orderProps}
    handlers={{ CONFIRM: () => ({ event: { type: 'SUCCESS', orderId: 'A7' } }) }}
  >
    <PlaceOrder />
  </FlowTestProvider>
)

// @intentflow/mcp and @intentflow/mcp/view
export const createServer = createMcpServer({
  flows,
  name: 'coffee-shop',
  version: '1.0.0',
  resolveSession: ({ authInfo }) => (authInfo ? { userId: authInfo.clientId } : {}),
})
// @ts-expect-error The session is not optional
createMcpServer({ flows, name: 'coffee-shop', version: '1.0.0' })
export const mountView = () => mountFlowView({ registry, container: FlowContainer })
