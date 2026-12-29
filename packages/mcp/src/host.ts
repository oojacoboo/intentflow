import { getUiCapability, RESOURCE_MIME_TYPE } from '@modelcontextprotocol/ext-apps/server'
import {
  CLIENT_CAPABILITIES_META_KEY,
  type ClientCapabilities,
  type McpServer,
  type ServerContext,
} from '@modelcontextprotocol/server'

/** What the host says it can do. Undefined over HTTP on a revision before 2026-07-28, which does not tell */
export type HostCapabilities = ClientCapabilities | undefined

/** Read on every call: a client states its capabilities with each request, and they can change */
export function capabilitiesOf(server: McpServer, { mcpReq }: ServerContext): HostCapabilities {
  const stated = mcpReq.envelope as Record<string, unknown> | undefined
  return (stated?.[CLIENT_CAPABILITIES_META_KEY] ??
    server.server.getClientCapabilities()) as HostCapabilities
}

/** False unless the host says so: nobody would answer the question */
export function canAskUser(capabilities: HostCapabilities): boolean {
  const elicitation = capabilities?.elicitation
  // A client from before URL elicitation states no mode and means forms
  return elicitation !== undefined && (elicitation.form !== undefined || !elicitation.url)
}

/** How the user meets a Flow: as a card, in the words of the model only, or unknown where the host does not tell */
export type Presentation = 'card' | 'words' | 'unknown'

function presentationOf(capabilities: HostCapabilities, hasView: boolean): Presentation {
  if (!hasView) return 'words'
  if (!capabilities) return 'unknown'
  const { mimeTypes = [] } = getUiCapability(capabilities) ?? {}
  return mimeTypes.includes(RESOURCE_MIME_TYPE) ? 'card' : 'words'
}

/** What the texts for the model depend on */
export interface Audience {
  presentation: Presentation
  /** Whether an event that can change something is for the user alone, because nobody can ask them about it */
  leavesLastStep: boolean
}

export const audienceOf = (
  capabilities: HostCapabilities,
  { hasView, confirm }: { hasView: boolean; confirm: 'user' | 'trust-host' },
): Audience => ({
  presentation: presentationOf(capabilities, hasView),
  leavesLastStep: confirm === 'user' && !canAskUser(capabilities),
})
