import type { APIRequestContext, Page } from '@playwright/test'
import type { ClientMessage, FlowErrorPayload, FlowSnapshot } from '@intentflow/core'
import { expect, test } from './coffee-shop.ts'

test('a reload goes on with the same Flows', async ({ shop, page }) => {
  await shop.say('Order a large latte')
  await shop.flow('Place Order').getByRole('button', { name: 'One More Latte' }).click()
  await expect(shop.inspector).toContainText('Revision2')
  await page.reload()
  const order = shop.flow('Place Order')
  await expect(order.getByRole('button', { name: 'Place Order: $10.50' })).toBeVisible()
  await order.getByRole('button', { name: /^Place Order/ }).click()
  await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
})

test('a forged event is refused and changes nothing', async ({ shop, page, request }) => {
  await shop.say('Order a large latte')
  await expect(shop.flow('Place Order')).toBeVisible()
  const [order] = (await post(request, page, { type: 'sync' })).snapshots
  const { errors } = await post(request, page, {
    type: 'event',
    eventId: 'forged-1',
    instanceId: order!.instanceId,
    event: { type: 'SUCCESS', orderId: '1', total: 0, readyAt: '2026-01-01T00:00:00.000Z' },
  })
  expect(errors).toMatchObject([{ code: 'INVALID_EVENT', instanceId: order!.instanceId }])

  const [unchanged] = (await post(request, page, { type: 'sync' })).snapshots
  expect(unchanged).toMatchObject({ state: 'reviewing', revision: order!.revision })
  await expect(shop.flow('Place Order').getByRole('button', { name: /^Place Order/ })).toBeVisible()
})

test('another customer cannot see or change the order', async ({ shop, page, request }) => {
  await shop.say('Order a large latte')
  await expect(shop.flow('Place Order')).toBeVisible()
  const [order] = (await post(request, page, { type: 'sync' })).snapshots
  expect((await post(request, page, { type: 'sync' }, 'sam')).snapshots).toEqual([])

  const { snapshots, errors } = await post(
    request,
    page,
    {
      type: 'event',
      eventId: 'other-1',
      instanceId: order!.instanceId,
      event: { type: 'CONFIRM' },
    },
    'sam',
  )
  expect(snapshots).toEqual([])
  expect(errors).toMatchObject([{ code: 'INSTANCE_NOT_FOUND' }])
  const [unchanged] = (await post(request, page, { type: 'sync' })).snapshots
  expect(unchanged).toMatchObject({ state: 'reviewing' })
})

/** Sends a message to the agent server without the app, in the thread the page is in */
async function post(
  request: APIRequestContext,
  page: Page,
  message: ClientMessage,
  customer = 'alex',
): Promise<{ snapshots: FlowSnapshot[]; errors: FlowErrorPayload[] }> {
  const threadId = await page.evaluate(() => sessionStorage.getItem('coffee-shop.thread'))
  const response = await request.post('agent', {
    headers: { accept: 'text/event-stream', 'x-demo-user': customer },
    data: {
      threadId,
      runId: crypto.randomUUID(),
      state: {},
      messages: [],
      tools: [],
      context: [],
      forwardedProps: { intentflow: message },
    },
  })
  expect(response.ok()).toBe(true)
  const events = (await response.text())
    .split('\n')
    .filter((line) => line.startsWith('data:'))
    .map((line) => JSON.parse(line.slice('data:'.length)))
  return {
    snapshots: events
      .filter(({ type }) => type === 'ACTIVITY_SNAPSHOT')
      .map(({ content }) => content),
    errors: events
      .filter(({ type, name }) => type === 'CUSTOM' && name === 'intentflow.error')
      .map(({ value }) => value),
  }
}
