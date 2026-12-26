import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium, expect } from '@playwright/test'
import react from '@vitejs/plugin-react'
import { build, preview } from 'vite'
import { refuseNodeModules } from './refuse-node-modules.ts'

test('a page in Chromium runs its Flows without a server', async (context) => {
  const outDir = 'dist-local'
  await build({
    configFile: false,
    logLevel: 'warn',
    plugins: [react(), refuseNodeModules],
    build: { outDir, rolldownOptions: { input: 'local.html' } },
  })
  const server = await preview({
    configFile: false,
    logLevel: 'warn',
    build: { outDir },
    preview: { host: '127.0.0.1', port: 0 },
  })
  context.after(() => server.close())
  const address = server.resolvedUrls?.local[0]
  assert(address)

  const browser = await chromium.launch()
  context.after(() => browser.close())
  const page = await browser.newPage()
  const problems: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(message.text())
  })
  page.on('pageerror', (error) => problems.push(error.message))
  await page.goto(`${address}local.html`)
  const order = page.getByRole('button', { name: 'Order a Mocha' })
  await expect(order).toBeVisible()

  // From here on nothing outside the page can answer
  await page.context().setOffline(true)
  const requests: string[] = []
  page.on('request', (request) => requests.push(request.url()))

  await order.click()
  await expect(page.getByText('State: review, size: small, order: none')).toBeVisible()
  await expect(page.getByRole('heading', { name: 'mocha' })).toBeVisible()
  await page.getByRole('button', { name: 'Large' }).click()
  await expect(page.getByText('State: review, size: large, order: none')).toBeVisible()
  await page.getByRole('button', { name: 'Place Order' }).click()
  await expect(page.getByText('State: done, size: large, order: A7')).toBeVisible()

  assert.deepEqual(requests, [])
  assert.deepEqual(problems, [])
})
