import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { createCoffeeShopMcp, readView } from './server.ts'

// Write nothing to stdout here: it carries the protocol
serveStdio(createCoffeeShopMcp({ viewHtml: await readView() }))
