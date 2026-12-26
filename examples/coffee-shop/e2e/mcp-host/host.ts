import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
  type ContentBlock,
} from '@modelcontextprotocol/client'
import {
  AppBridge,
  getToolUiResourceUri,
  isToolVisibilityAppOnly,
  PostMessageTransport,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/app-bridge'
import { EXTENSION_ID } from '@modelcontextprotocol/ext-apps/server'

/**
 * As much of an MCP host as it takes to show a view: calls the tool that the address names, as a model
 * would, and gives the result to the view that belongs to the tool
 *
 * ?tool=order_place&arguments={"lines":[{"item":"latte"}]}&theme=dark
 */
const parameters = new URLSearchParams(location.search)
const input = JSON.parse(parameters.get('arguments') ?? '{}') as Record<string, unknown>
const theme = parameters.get('theme') === 'dark' ? 'dark' : 'light'
document.documentElement.style.colorScheme = theme

const hostInfo = { name: 'example-host', version: '1.0.0' }
const client = new Client(hostInfo, {
  capabilities: { extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } } },
  versionNegotiation: { mode: 'auto' },
})
await client.connect(new StreamableHTTPClientTransport(new URL('mcp', location.href)))

const { tools } = await client.listTools()
const tool = tools.find(({ name }) => name === parameters.get('tool'))
if (!tool || isToolVisibilityAppOnly(tool)) throw new Error('The model has no such tool')
const uri = getToolUiResourceUri(tool)
if (!uri) throw new Error(`${tool.name} has no view`)
const { contents } = await client.readResource({ uri })
const [page] = contents
if (!page || !('text' in page)) throw new Error(`${uri} is not a page`)

const result = await client.callTool({ name: tool.name, arguments: input })
note('What the Model Reads', textOf(result.content))

const iframe = document.createElement('iframe')
iframe.title = tool.title ?? tool.name
iframe.setAttribute('sandbox', 'allow-scripts')
document.querySelector('#view')!.append(iframe)

const bridge = new AppBridge(
  // Without the client the bridge forwards nothing by itself, so each call can be checked and noted
  null,
  hostInfo,
  { serverTools: {}, updateModelContext: { text: {} } },
  { hostContext: { theme, displayMode: 'inline', availableDisplayModes: ['inline'] } },
)
bridge.oncalltool = async (call): Promise<CallToolResult> => {
  note('Calls From the View', JSON.stringify(call))
  const called = tools.find(({ name }) => name === call.name)
  if (!called || !isToolVisibilityAppOnly(called)) throw new Error('Not a tool of the view')
  return client.callTool(call)
}
bridge.onupdatemodelcontext = async ({ content = [] }) => {
  note('What the Model Reads', textOf(content))
  return {}
}
bridge.addEventListener('sizechange', ({ height }) => {
  if (height !== undefined) iframe.style.height = `${height}px`
})
bridge.addEventListener('initialized', () => {
  void bridge.sendToolInput({ arguments: input }).then(() => bridge.sendToolResult(result))
})

// What the MCP Apps specification prescribes for a view that asks for no origins
const policy =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'"
iframe.srcdoc = page.text.replace(
  '<head>',
  `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`,
)
await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!))

function textOf(content: ContentBlock[]): string {
  return content.map((block) => (block.type === 'text' ? block.text : '')).join('\n')
}

function note(list: string, text: string): void {
  const heading = [...document.querySelectorAll('h2')].find(
    ({ textContent }) => textContent === list,
  )
  const entry = document.createElement('li')
  entry.append(Object.assign(document.createElement('pre'), { textContent: text }))
  heading?.nextElementSibling?.append(entry)
}
