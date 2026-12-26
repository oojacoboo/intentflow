import {
  FlowDefinitionError,
  FlowError,
  toolName,
  type FlowSnapshot,
  type JsonObjectSchema,
  type Session,
} from '@intentflow/core'
import {
  createFlowEngine,
  createRegistry,
  openingHasConsequences,
  REPLACES_OVER_MCP,
  withReading,
  withReplaces,
  type Decision,
  type FlowRegistry,
} from '@intentflow/core/runtime'
import type { McpUiResourceMeta } from '@modelcontextprotocol/ext-apps'
import {
  registerAppResource,
  registerAppTool,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server'
import {
  McpServer,
  type AuthInfo,
  type McpRequestContext,
  type ServerContext,
  type StandardSchemaWithJSON,
} from '@modelcontextprotocol/server'
import {
  createCalls,
  eventCallInputSchema,
  SEND_EVENT_TOOL,
  type CallsOptions,
  type ToolResult,
} from './calls.ts'
import { createConfirmation } from './confirmation.ts'
import { sha256 } from './hash.ts'
import { capabilitiesOf } from './host.ts'
import { isFault } from './refusal.ts'
import { createResults } from './results.ts'
import { createSigner } from './signer.ts'
import { RUN_TOOL } from './ui-protocol.ts'

const reservedToolNames = [SEND_EVENT_TOOL, RUN_TOOL]

/** Where a call came from. Over stdio neither is set, and the user is whoever started the process */
export interface McpCaller {
  /** What the token verifier in front of the MCP handler made of the access token */
  authInfo?: AuthInfo
  request?: Request
}

/** The bundled page that shows Flows inside an MCP host, with what it asks of the host */
export interface FlowViewResource extends McpUiResourceMeta {
  /** One HTML file with its scripts and styles inside */
  html: string
}

export interface McpServerOptions {
  /**
   * The Flows of the application
   *
   * A function makes them for each caller, with the application's API as that caller.
   */
  registry: FlowRegistry | ((caller: McpCaller) => FlowRegistry | Promise<FlowRegistry>)
  name: string
  version: string
  /** Who is calling. Return `{}` for someone who is not signed in. Decides which tools are listed */
  resolveSession: (caller: McpCaller) => Session | Promise<Session>
  /** Without one, Flows are text only */
  view?: FlowViewResource
  /**
   * Who has to agree to what the model does when it can run an event handler which may change something
   *
   * `user`, the default, asks the user through the host. `trust-host` goes ahead and relies on the host's own
   * approval of tool calls.
   */
  confirm?: 'user' | 'trust-host'
  /**
   * Says what a Flow shows, in the question that the user answers before an event with consequences
   *
   * The question then ends with this text. Without one, it lists all the props and the context. The user agrees
   * to what they read there, so name everything that the event does. It is not cut short: a question of more than
   * 4,000 characters is not asked.
   */
  describeFlow?: (snapshot: FlowSnapshot) => string | undefined
  /** intentIds of Flows whose event handlers change nothing, besides those that declare `readOnly` */
  readOnlyFlows?: readonly string[]
  /**
   * Signs the token of a view and the questions of `confirm`; at least 32 bytes
   *
   * Set it when several processes serve the same users, or when a card should still work after a restart.
   * Without one, each process makes up its own.
   */
  secret?: string | Uint8Array
  /** The confidence that a call of the model needs, from 0 to 1. Defaults to 0.5 */
  minimumConfidence?: number
  /** What happens when part of a request has no place, for every intent that does not say. Defaults to `ask` */
  whenUnmatched?: 'ask' | 'proceed'
  /** Receives each judgement of a call, to tune the limits by. It holds words of the user */
  onDecision?: (decision: Decision) => void
  /** Defaults to 60 seconds. Infinity means no limit */
  handlerTimeoutMs?: number
  /** Receives what broke while a tool ran. Defaults to `console.error` */
  onError?: (error: FlowError) => void
}

/** Makes the server of one connection or request; `serveStdio` and `createMcpHandler` call it */
export type FlowMcpServerFactory = (context?: Partial<McpRequestContext>) => Promise<McpServer>

/**
 * Serves the Flows of an application as MCP tools. It holds no Flow between two calls
 *
 * Throws a FlowDefinitionError when a tool name is taken. With a function as the registry, the first caller
 * meets that error.
 */
export function createMcpServer(options: McpServerOptions): FlowMcpServerFactory {
  const { registry: given, name, version, view, resolveSession, confirm = 'user' } = options
  const { minimumConfidence, whenUnmatched, onDecision, handlerTimeoutMs, describeFlow } = options
  const { onError = (error) => console.error(`MCP server "${name}"`, error) } = options
  // Also for JavaScript, and for a value from a configuration file: a typo must not skip the user
  if (confirm !== 'user' && confirm !== 'trust-host') {
    throw new RangeError(`confirm must be 'user' or 'trust-host', not ${JSON.stringify(confirm)}`)
  }
  const limits = { minimumConfidence, whenUnmatched, handlerTimeoutMs }
  // Throws now what the engine of the first call would throw
  createFlowEngine({ ...limits, registry: createRegistry({ name, version, flows: [] }) })

  const hasView = view !== undefined
  const signer = createSigner(options.secret)
  const confirmation = createConfirmation(signer)
  const readOnlyFlows = new Set(options.readOnlyFlows)
  if (typeof given !== 'function') assertServable(given)
  let viewUri: Promise<string> | undefined

  function assertServable(registry: FlowRegistry): void {
    for (const { intentId } of registry.getFlows()) assertToolName(intentId)
    for (const intentId of readOnlyFlows) {
      if (!registry.hasFlow(intentId)) {
        throw new FlowDefinitionError(intentId, 'readOnlyFlows', 'is not registered')
      }
    }
  }

  async function registryFor(caller: McpCaller): Promise<FlowRegistry> {
    if (typeof given !== 'function') return given
    const registry = await given(caller)
    assertServable(registry)
    return registry
  }

  const readOnlyIn = (registry: FlowRegistry) => (intentId: string) => {
    const { isReadOnly: isDeclared, handlers } = registry.getRegistration(intentId) ?? {}
    return readOnlyFlows.has(intentId) || isDeclared === true || handlers?.size === 0
  }

  return async (connection = {}) => {
    const callerOf = (context?: ServerContext): McpCaller => ({
      authInfo: context?.http?.authInfo ?? connection.authInfo,
      request: context?.http?.req ?? connection.requestInfo,
    })
    const listedSession = await resolveSession(callerOf())
    const listedRegistry = await registryFor(callerOf())
    const listedResults = createResults({ registry: listedRegistry, onError })
    const isReadOnly = readOnlyIn(listedRegistry)

    const server = new McpServer({ name, version }, { instructions: instructionsOf(name) })

    /** Runs a tool with what belongs to its caller. Whatever goes wrong before is a tool error too */
    async function answer(
      context: ServerContext,
      act: (calls: ReturnType<typeof createCalls>) => Promise<ToolResult>,
      fail = (error: FlowError): ToolResult => listedResults.ofFailure(error),
    ): Promise<ToolResult> {
      try {
        // A server made for one HTTP request ends with it. One that serves a connection may outlive a sign-out,
        // and over HTTP an access token too
        const isOneRequest = connection.requestInfo !== undefined
        const session = isOneRequest ? listedSession : await resolveSession(callerOf(context))
        const registry =
          isOneRequest || !context.http ? listedRegistry : await registryFor(callerOf(context))
        const callsOptions: CallsOptions = {
          ...limits,
          onDecision,
          name,
          registry,
          session,
          capabilities: capabilitiesOf(server, context),
          context,
          signer,
          confirmation,
          results: createResults({ registry, onError }),
          hasView,
          confirm,
          describeFlow,
          isReadOnly: readOnlyIn(registry),
          onError,
        }
        return await act(createCalls(callsOptions))
      } catch (thrown) {
        const error = FlowError.from(thrown)
        if (isFault(error)) onError(error)
        return fail(error)
      }
    }

    viewUri ??= view && uriOf(name, view.html)
    const resourceUri = await viewUri
    const forModel = { ui: { visibility: ['model' as const], ...(resourceUri && { resourceUri }) } }

    const definitions = listedRegistry.toToolDefinitions({ session: listedSession })
    for (const definition of definitions) {
      const { intentId, title, description, inputSchema } = definition
      const canActAtOnce = openingHasConsequences(
        { registry: listedRegistry },
        { intentId, isReadOnly },
      )
      registerAppTool(
        server,
        definition.name,
        {
          title,
          description,
          inputSchema: unparsed(withReading(withReplaces(inputSchema, REPLACES_OVER_MCP))),
          // Opening most Flows only reads; what they can change waits for an event
          annotations: {
            readOnlyHint: isReadOnly(intentId) && !canActAtOnce,
            destructiveHint: canActAtOnce,
          },
          _meta: forModel,
        },
        (input, context) => answer(context, (calls) => calls.open(intentId, input)),
      )
    }

    if (definitions.length > 0) {
      const schema = eventCallInputSchema(definitions.map((definition) => definition.name))
      registerAppTool(
        server,
        SEND_EVENT_TOOL,
        {
          title: 'Send Flow Events',
          description: confirm === 'user' ? `${sendEvents} ${userIsAsked}` : sendEvents,
          inputSchema: unparsed(withReading(withReplaces(schema, REPLACES_OVER_MCP))),
          annotations: { readOnlyHint: false, destructiveHint: true },
          _meta: forModel,
        },
        (input, context) => answer(context, (calls) => calls.sendEvent(input)),
      )
    }

    if (view && resourceUri) {
      registerAppTool(
        server,
        RUN_TOOL,
        {
          title: 'Run for Flow View',
          description: 'Used by the Flow that is shown to the user. Not for the model.',
          inputSchema: unparsed(runInputSchema),
          annotations: { readOnlyHint: false, destructiveHint: true },
          _meta: { ui: { visibility: ['app'] } },
        },
        (request, context) =>
          answer(
            context,
            (calls) => calls.run(request),
            (error) => listedResults.ofRun({ error: error.toPayload() }),
          ),
      )
      const { html, ...ui } = view
      const page = { uri: resourceUri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta: { ui } }
      registerAppResource(server, 'IntentFlow', resourceUri, {}, () => ({ contents: [page] }))
    }
    return server
  }
}

const sendEvents =
  'Opens a Flow and does something in it for the user, such as confirming an order they have agreed to. Give the tool and the whole input as for opening it, and the events in order. The result of an earlier call lists what is possible. Name the Flow that is shown now in "replaces". If the screen has reported that it is done, do not do it again.'
const userIsAsked = 'The user is asked before anything that cannot be taken back.'

/** What the view sends is read in `calls.ts`, so that it gets its own form of answer whatever is wrong */
const runInputSchema: JsonObjectSchema = {
  type: 'object',
  properties: {
    viewToken: { type: 'string' },
    type: { enum: ['hydrate', 'handle'] },
    intentId: { type: 'string' },
  },
  required: ['viewToken', 'type', 'intentId'],
}

function assertToolName(intentId: string): void {
  const name = toolName(intentId)
  if (reservedToolNames.includes(name)) {
    throw new FlowDefinitionError(
      intentId,
      'intentId',
      `the tool name "${name}" is reserved for the MCP server`,
    )
  }
}

function instructionsOf(name: string): string {
  return `The tools of ${name} open Flows: small screens for one task, such as an order. A result names the instanceId of its Flow, its state, and the events the user can send. Opening a Flow does not finish the task. Never say that something was done before the state of the Flow says so.

Before you open one, compare what the user asked for, part by part, with what the tool takes and what its description says. When every part has its place, open it at once. When a part has none, do not leave it out silently: work out what the user most likely wants it for, say that it is not offered, and offer the closest things that are. A result with NEEDS_CLARIFICATION means that nothing was opened and that the user has to be asked first.

The user can change a Flow on the screen without a word to you. Read what the screen last reported before you say how it stands or change it. To change it, call its tool again with the whole input as it should be now, and name the old one in "replaces". What the user chose on the screen is lost unless you give it again, in the input or as an event of flow_send_event. To do something in it for the user, call flow_send_event with the same input and the events in order. When the screen has reported that something is done, do not do it again.`
}

/** Advertises an input schema but checks nothing, so that what is wrong is answered in words the model can act on */
function unparsed(schema: JsonObjectSchema): StandardSchemaWithJSON<Record<string, unknown>> {
  return {
    '~standard': {
      version: 1,
      vendor: 'intentflow',
      validate: (value) => ({ value: (value ?? {}) as Record<string, unknown> }),
      jsonSchema: { input: () => schema, output: () => schema },
    },
  }
}

/** Hosts cache a view by its address, so the address changes with the content */
async function uriOf(name: string, html: string): Promise<string> {
  const digits = await sha256(html)
  const host = name
    .toLowerCase()
    .replaceAll(/[^a-z\d]+/g, '-')
    .replaceAll(/^-|-$/g, '')
  return `ui://${host || 'intentflow'}/flow-${digits.slice(0, 16)}.html`
}
