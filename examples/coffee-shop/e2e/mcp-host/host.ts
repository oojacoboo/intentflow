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
 * As much of an MCP host as it takes to show views, one card for each tool call as in a conversation
 *
 * The page's address says what the host can do: `?theme=dark`, `?origin=shared` for views that share an
 * origin and with it their storage, and `?viewState` for a host that keeps the state of its views.
 */
export interface TestHost {
  /** Calls a tool as a model would, and shows its card. Resolves with what the model gets */
  callTool: (name: string, input: Record<string, unknown>) => Promise<CallToolResult>
  /** Takes a card off the page and shows it anew, with the result it had the first time */
  drawAgain: (position: number) => Promise<void>
}

declare global {
  // oxlint-disable-next-line no-var -- the only way to declare a global
  var testHost: TestHost | undefined
}

interface Card {
  tool: string
  title: string
  html: string
  input: Record<string, unknown>
  result: CallToolResult
  element: HTMLElement
  bridge?: AppBridge
  keptState: Record<string, unknown> | null
}

const parameters = new URLSearchParams(location.search)
const theme = parameters.get('theme') === 'dark' ? 'dark' : 'light'
const sharesOrigin = parameters.get('origin') === 'shared'
const keepsState = parameters.has('viewState')
document.documentElement.style.colorScheme = theme

const hostInfo = { name: 'example-host', version: '1.0.0' }
const client = new Client(hostInfo, {
  capabilities: { extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } } },
  versionNegotiation: { mode: 'auto' },
})
await client.connect(new StreamableHTTPClientTransport(new URL('mcp', location.href)))
const { tools } = await client.listTools()
const cards: Card[] = []

globalThis.testHost = {
  async callTool(name, input) {
    const tool = tools.find((other) => other.name === name)
    if (!tool || isToolVisibilityAppOnly(tool)) throw new Error('The model has no such tool')
    const result = await client.callTool({ name, arguments: input })
    note('What the Model Reads', textOf(result.content))
    const uri = getToolUiResourceUri(tool)
    if (!uri) return result
    const { contents } = await client.readResource({ uri })
    const [page] = contents
    if (!page || !('text' in page)) throw new Error(`${uri} is not a page`)
    const element = document.createElement('section')
    document.querySelector('#cards')!.append(element)
    const card: Card = {
      tool: name,
      title: tool.title ?? name,
      html: page.text,
      input,
      result,
      element,
      keptState: null,
    }
    cards.push(card)
    await draw(card)
    return result
  },
  async drawAgain(position) {
    const card = cards[position]!
    await card.bridge?.teardownResource({})
    await card.bridge?.close()
    card.element.replaceChildren()
    await draw(card)
  },
}

async function draw(card: Card): Promise<void> {
  const iframe = document.createElement('iframe')
  iframe.title = card.title
  iframe.setAttribute('sandbox', sharesOrigin ? 'allow-scripts allow-same-origin' : 'allow-scripts')
  card.element.append(iframe)

  const bridge = new AppBridge(
    // Without the client the bridge forwards nothing by itself, so each call can be checked and noted
    null,
    hostInfo,
    {
      serverTools: {},
      updateModelContext: { text: {} },
      ...(keepsState && { viewState: { maxBytes: 100_000 } }),
    },
    {
      hostContext: {
        theme,
        displayMode: 'inline',
        availableDisplayModes: ['inline'],
        ...(keepsState && { viewState: card.keptState }),
      },
    },
  )
  card.bridge = bridge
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
  bridge.onsetviewstate = async ({ state }) => {
    card.keptState = state
    return {}
  }
  bridge.addEventListener('sizechange', ({ height }) => {
    if (height !== undefined) iframe.style.height = `${height}px`
  })
  bridge.addEventListener('initialized', () => {
    void bridge
      .sendToolInput({ arguments: card.input })
      .then(() => bridge.sendToolResult(card.result))
  })

  // What the MCP Apps specification prescribes for a view that asks for no origins
  const policy =
    "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' data:; connect-src 'none'"
  iframe.srcdoc = card.html.replace(
    '<head>',
    `<head><meta http-equiv="Content-Security-Policy" content="${policy}">`,
  )
  await bridge.connect(new PostMessageTransport(iframe.contentWindow!, iframe.contentWindow!))
}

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
