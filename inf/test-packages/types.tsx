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
} from '@intentflow/core'
import { flowsToA2uiCatalog } from '@intentflow/core/a2ui'
import {
  createFlowClient,
  createRegistry,
  createRunner,
  defineEventHandlers,
  defineHydrator,
  defineIntent,
  hybridMatcher,
  keywordMatcher,
  openingHasConsequences,
  type FlowAgent,
  type FlowRegistry,
  type FlowRunner,
  type FlowStorage,
  type ToolCall,
} from '@intentflow/core/runtime'
import { createMcpServer } from '@intentflow/mcp'
import { mountFlowView } from '@intentflow/mcp/view'
import {
  agUiAgent,
  createClientRegistry,
  FlowHost,
  IntentFlowProvider,
  useFlowDispatch,
  useFlowProps,
  useFlowState,
} from '@intentflow/react'
import { createTestClient, FlowTestProvider } from '@intentflow/react/testing'
import { createAgentHandler, type ModelAgent } from '@intentflow/server'
import { aiSdkAgent, aiSdkEmbed, llmMatcher } from '@intentflow/server/ai-sdk'
import { Button, createTheme, FlowContainer, Stack, Text } from '@intentflow/ui'
import { tool, type EmbeddingModel, type LanguageModel } from 'ai'
import * as z from 'zod'
import { orderFlow } from './order-flow.ts'
import { createShop } from './registry.ts'

type OrderFlow = typeof orderFlow

// @intentflow/core
export const orderProps: FlowProps<OrderFlow> = { drink: 'latte', price: 4.5 }
// @ts-expect-error The price is a number
export const wrongProps: FlowProps<OrderFlow> = { drink: 'latte', price: '4.5' }
export const event: FlowEvent<OrderFlow> = { type: 'SELECT_SIZE', size: 'large' }
// @ts-expect-error Only a handler raises it
export const internalEvent: FlowEvent<OrderFlow> = { type: 'SUCCESS', orderId: 'A7' }
export const orderId = (context: FlowContext<OrderFlow>): string | null => context.orderId
export const intentId: 'order.place' = orderFlow.intentId
export const parsed = parseClientEvent(orderFlow, event)
// @ts-expect-error Not an error code
export const wrongCode = new FlowError('NO_SUCH_CODE', 'Nothing')

// @intentflow/core/runtime and @intentflow/core/a2ui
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
const shop: FlowRegistry = createShop()
export const runner: FlowRunner = createRunner({ registry: shop, session: { userId: 'ada' } })
export const actsAtOnce: boolean = openingHasConsequences(
  { registry: shop },
  { intentId: 'order.place', isReadOnly: runner.isReadOnly },
)
// @ts-expect-error The version is missing
createRegistry({ name: 'coffee-shop', flows: [] })
export const localAgent: FlowAgent = {
  async run({ tools, write, signal }) {
    const result = await tools[0]?.execute({ drink: 'latte' })
    if (!signal.aborted) write(JSON.stringify(result))
    // @ts-expect-error Text only
    write(1)
  },
}
export const catalog = flowsToA2uiCatalog(shop, 'https://example.com/catalog')
const storage: FlowStorage = {
  getItem: async () => null,
  setItem: async () => {},
  removeItem: async () => {},
}
const client = createFlowClient({ registry: shop, agent: agUiAgent({ url: '/agent' }), storage })
export const toolCalls: ToolCall[] = client.getState().toolCalls
export const isAnswering: boolean = client.getState().isAnswering
export const stop: () => Promise<void> = client.stop

// @intentflow/server and @intentflow/server/ai-sdk
export const matcher = (model: LanguageModel) =>
  hybridMatcher({ fast: keywordMatcher(), slow: llmMatcher({ model }) })
export const embed = (model: EmbeddingModel) => aiSdkEmbed(model)
export const agent = (model: LanguageModel): ModelAgent =>
  aiSdkAgent({
    model,
    tools: {
      search: tool({
        inputSchema: z.object({ query: z.string() }),
        execute: ({ query }) => query.length,
      }),
    },
  })
export const askerAgent = (model: LanguageModel): ModelAgent =>
  aiSdkAgent({
    model,
    toolNames: ['who_am_i'],
    tools: ({ session }) => ({
      who_am_i: tool({
        inputSchema: z.object({}),
        execute: () => ({ userId: session.userId }),
      }),
    }),
  })
export const ownAgent: ModelAgent = {
  async run({ tools, write, call }) {
    const name: string | undefined = tools[0]?.name
    if (name) call(name, { drink: 'latte' })
    // @ts-expect-error Text only
    write(1)
  },
}
export const handler: (request: Request) => Promise<Response> = createAgentHandler(ownAgent)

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
  // @ts-expect-error Only a handler raises it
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

export const app = (
  <IntentFlowProvider client={client} registry={registry} platform="web">
    <FlowHost container={FlowContainer} />
  </IntentFlowProvider>
)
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
  registry: ({ request }) => (request ? shop : createShop()),
  name: 'coffee-shop',
  version: '1.0.0',
  resolveSession: ({ authInfo }) => (authInfo ? { userId: authInfo.clientId } : {}),
})
// @ts-expect-error The session is not optional
createMcpServer({ registry: shop, name: 'coffee-shop', version: '1.0.0' })
export const mountView = () =>
  mountFlowView({ flows: [orderFlow], registry, container: FlowContainer })
// @ts-expect-error The machine of a Flow runs in the view
mountFlowView({ registry })
