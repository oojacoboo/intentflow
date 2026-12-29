import { serveStdio } from '@modelcontextprotocol/server/stdio'
import { readSecret } from './secret.ts'
import { createCoffeeShopMcp, readView } from './server.ts'

// The shop that `make start` runs, by the name of its container
const shopUrl = process.env['SHOP_URL'] || 'http://server:4101'

// Write nothing to stdout here: it carries the protocol
serveStdio(createCoffeeShopMcp({ viewHtml: await readView(), shopUrl, secret: await readSecret() }))
