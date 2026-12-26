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

/** Whether the user can be looking at a view. True where the host does not tell, or none would ever work there */
export function canShowViews(capabilities: HostCapabilities): boolean {
  if (!capabilities) return true
  return getUiCapability(capabilities)?.mimeTypes?.includes(RESOURCE_MIME_TYPE) ?? false
}
