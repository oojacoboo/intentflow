import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMcpServer } from '@intentflow/mcp'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { createShop } from './flow-server.ts'

test('an MCP client lists the tools and opens a Flow', async () => {
  const createServer = createMcpServer({
    flows: createShop(),
    name: 'coffee-shop',
    version: '1.0.0',
    resolveSession: () => ({ userId: 'ada' }),
  })
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
  const server = await createServer()
  await server.connect(serverSide)
  const client = new Client({ name: 'test host', version: '1.0.0' })
  await client.connect(clientSide)

  const { tools } = await client.listTools()
  assert.deepEqual(tools.map(({ name }) => name).toSorted(), [
    'flow_get',
    'flow_send_event',
    'order_place',
  ])
  const opened = await client.callTool({ name: 'order_place', arguments: { drink: 'mocha' } })
  assert.notEqual(opened.isError, true)
  assert.deepEqual((opened.structuredContent as { props: object }).props, {
    drink: 'mocha',
    price: 4.5,
  })
  await client.close()
})
