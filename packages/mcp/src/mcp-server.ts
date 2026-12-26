import {
  FlowDefinitionError,
  toolName,
  type FlowError,
  type JsonObjectSchema,
  type Session,
} from '@intentflow/core'
import { openingHasConsequences, type FlowServer } from '@intentflow/server'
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
import * as z from 'zod'
import { createCalls, GET_TOOL, SEND_EVENT_TOOL, type Call, type ToolResult } from './calls.ts'
import { createConfirmation } from './confirmation.ts'
import { capabilitiesOf } from './host.ts'
import { forModel } from './input-schema.ts'
import { createResults } from './results.ts'
import { createSigner } from './signer.ts'
import { createThreads } from './threads.ts'
import { UI_EVENT_TOOL, uiRequestSchema } from './ui-protocol.ts'

const reservedToolNames = [GET_TOOL, SEND_EVENT_TOOL, UI_EVENT_TOOL]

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
  flows: FlowServer
  name: string
  version: string
  /** Who is calling. Return `{}` for someone who is not signed in */
  resolveSession: (caller: McpCaller) => Session | Promise<Session>
  /**
   * Places a caller in a thread of the application, such as the one of the page the user looks at
   *
   * That caller then acts in this thread and in no other, as the session of `resolveSession`. Return
   * undefined for the thread that the server makes itself. The caller must not be able to choose the name:
   * take it from something the application issued.
   */
  resolveThread?: (caller: McpCaller) => string | undefined | Promise<string | undefined>
  /** Without one, Flows are text only */
  view?: FlowViewResource
  /**
   * Who has to agree to what the model does when it can run an event handler which may change something
   *
   * `user`, the default, asks the user through the host, and refuses where the host cannot ask.
   * `trust-host` goes ahead and relies on the host's own approval of tool calls.
   */
  confirm?: 'user' | 'trust-host'
  /** intentIds of Flows whose event handlers change nothing, besides those that declare `readOnly` */
  readOnlyFlows?: readonly string[]
  /**
   * Signs thread names, view tokens and confirmations; at least 32 bytes
   *
   * Needed when several processes serve the same users, or when instances outlive the process.
   */
  secret?: string | Uint8Array
  /** Receives what broke while a tool ran. Defaults to `console.error` */
  onError?: (error: FlowError) => void
}

/** Makes the server of one connection or request; `serveStdio` and `createMcpHandler` call it */
export type FlowMcpServerFactory = (context?: Partial<McpRequestContext>) => Promise<McpServer>

/** Serves the Flows of a Flow server as MCP tools; throws a FlowDefinitionError when a tool name is taken */
export function createMcpServer(options: McpServerOptions): FlowMcpServerFactory {
  const { flows, name, version, view, resolveSession, resolveThread, confirm = 'user' } = options
  const { registry } = flows
  // Also for JavaScript, and for a value from a configuration file: a typo must not skip the user
  if (confirm !== 'user' && confirm !== 'trust-host') {
    throw new RangeError(`confirm must be 'user' or 'trust-host', not ${JSON.stringify(confirm)}`)
  }
  const readOnlyFlows = new Set(options.readOnlyFlows)
  for (const { intentId } of registry.getFlows()) assertToolName(intentId)
  for (const intentId of readOnlyFlows) {
    if (!registry.hasFlow(intentId)) {
      throw new FlowDefinitionError(intentId, 'readOnlyFlows', 'is not registered')
    }
  }

  const hasView = view !== undefined
  const signer = createSigner(options.secret)
  const threads = createThreads(signer)
  const isReadOnly = (intentId: string) => {
    const { isReadOnly: isDeclared, handlers } = registry.getRegistration(intentId) ?? {}
    return readOnlyFlows.has(intentId) || isDeclared === true || handlers?.size === 0
  }
  const results = createResults({
    registry,
    threads,
    onError: options.onError ?? ((error) => console.error(`MCP server "${name}"`, error)),
  })
  const confirmation = createConfirmation(signer, threads)
  const calls = createCalls({ flows, threads, results, confirmation, hasView, confirm, isReadOnly })
  let viewUri: Promise<string> | undefined

  /** Turns whatever goes wrong into a tool error, so that the model learns of it */
  async function answer(work: () => Promise<ToolResult>): Promise<ToolResult> {
    try {
      return await work()
    } catch (thrown) {
      return results.ofFailure(results.toPayload(thrown))
    }
  }

  return async (connection = {}) => {
    const callerOf = (context?: ServerContext): McpCaller => ({
      authInfo: context?.http?.authInfo ?? connection.authInfo,
      request: context?.http?.req ?? connection.requestInfo,
    })
    const listedSession = await resolveSession(callerOf())
    // A server made for one HTTP request ends with it. One that serves a connection may outlive a sign-out
    const sessionOf = async (context: ServerContext) =>
      connection.requestInfo ? listedSession : resolveSession(callerOf(context))

    const server = new McpServer({ name, version }, { instructions: instructionsOf(name) })
    const callOf = async (context: ServerContext): Promise<Call> => ({
      session: await sessionOf(context),
      resolvedThread: threads.assertResolved(await resolveThread?.(callerOf(context))),
      capabilities: capabilitiesOf(server, context),
      context,
    })
    viewUri ??= view && uriOf(name, view.html)
    const resourceUri = await viewUri

    for (const definition of registry.toToolDefinitions({ session: listedSession })) {
      const { intentId, title, description } = definition
      const canActAtOnce = openingHasConsequences(registry, { intentId, isReadOnly })
      registerAppTool(
        server,
        definition.name,
        {
          title,
          description,
          inputSchema: unparsed(forModel(definition.inputSchema)),
          // Opening most Flows only reads; what they can change waits for an event
          annotations: {
            readOnlyHint: isReadOnly(intentId) && !canActAtOnce,
            destructiveHint: canActAtOnce,
          },
          _meta: { ui: { visibility: ['model'], ...(resourceUri && { resourceUri }) } },
        },
        (entities, context) =>
          answer(async () => calls.open(intentId, entities, await callOf(context))),
      )
    }

    registerAppTool(
      server,
      GET_TOOL,
      {
        title: 'Get Flow',
        description:
          'Reads an open Flow: its state, what it shows, and what the user can do next. The user can change a Flow without you seeing it, so read it before you say how it stands.',
        inputSchema: instanceSchema,
        annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
        _meta: { ui: { visibility: ['model'] } },
      },
      (input, context) => answer(async () => calls.read(input, await callOf(context))),
    )

    registerAppTool(
      server,
      SEND_EVENT_TOOL,
      {
        title: 'Send Flow Event',
        description:
          'Does something in an open Flow for the user, such as confirming it. Send only what the user asked for, and only an event that the Flow lists. The user may be asked to confirm it. If a call gets no answer, read the Flow before you send again.',
        inputSchema: modelEventSchema,
        annotations: { readOnlyHint: false, destructiveHint: true },
        _meta: { ui: { visibility: ['model'] } },
      },
      (input, context) => answer(async () => calls.sendModelEvent(input, await callOf(context))),
    )

    if (view && resourceUri) {
      registerAppTool(
        server,
        UI_EVENT_TOOL,
        {
          title: 'Flow View Event',
          description: 'Used by the Flow that is shown to the user. Not for the model.',
          inputSchema: uiRequestSchema,
          annotations: { readOnlyHint: false, destructiveHint: true },
          _meta: { ui: { visibility: ['app'] } },
        },
        (request, context) => answer(async () => calls.answerView(request, await callOf(context))),
      )
      const { html, ...ui } = view
      const page = { uri: resourceUri, mimeType: RESOURCE_MIME_TYPE, text: html, _meta: { ui } }
      registerAppResource(server, 'IntentFlow', resourceUri, {}, () => ({ contents: [page] }))
    }
    return server
  }
}

const instanceSchema = z.object({
  instanceId: z.string().min(1).describe('The instanceId from the result that opened the Flow'),
  thread: z
    .string()
    .optional()
    .describe('The thread from the result that opened the Flow, if it named one'),
})

const modelEventSchema = instanceSchema.extend({
  event: z.string().min(1).describe('One of the events the Flow lists, such as "CONFIRM"'),
  payload: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('What the event asks for, if anything'),
})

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
  return `The tools of ${name} open Flows: small screens for one task, such as an order. A result names the instanceId of its Flow, its state, and the events the user can send. Opening a Flow does not finish the task. Never say that something was done before the state of the Flow says so.`
}

/** Advertises a Flow's input schema but checks nothing, because the Flow server parses the entities itself */
function unparsed(schema: JsonObjectSchema): StandardSchemaWithJSON<Record<string, unknown>> {
  return {
    '~standard': {
      version: 1,
      vendor: 'intentflow',
      validate: (value) => ({ value: value as Record<string, unknown> }),
      jsonSchema: { input: () => schema, output: () => schema },
    },
  }
}

/** Hosts cache a view by its address, so the address changes with the content */
async function uriOf(name: string, html: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(html))
  const digits = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0'))
  const host = name
    .toLowerCase()
    .replaceAll(/[^a-z\d]+/g, '-')
    .replaceAll(/^-|-$/g, '')
  return `ui://${host || 'intentflow'}/flow-${digits.join('').slice(0, 16)}.html`
}
