import type { Locator, Page } from '@playwright/test'
import { abortedAnswer, expect, picture, test, type CoffeeShop } from './coffee-shop.ts'

const take = async (page: Page, project: string, state: string) => {
  await page.waitForTimeout(400)
  await page.screenshot({
    path: picture(`${project}/${state}`),
    fullPage: true,
  })
}

/** Opens an order, and keeps back what the model says about it until `speak` is called */
async function openOrder(shop: CoffeeShop, page: Page) {
  let release: (() => void) | undefined
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route('**/agent', async (route) => {
    const { messages } = route.request().postDataJSON() as { messages: { role: string }[] }
    if (messages.at(-1)!.role === 'tool') await released
    await route.continue()
  })
  await shop.say('Order a large latte')
  const order = shop.flow('Place Order')
  await expect(order).toBeVisible()
  return {
    order,
    speak: async () => {
      release?.()
      await expect(shop.conversation.getByText('Here is your latte.')).toBeAttached()
      await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    },
  }
}

/** Asks for something below an order that the model has spoken about, and keeps the answer back until it is called */
async function askBelowOrder(shop: CoffeeShop, text: string) {
  await shop.say('Order a large latte')
  await expect(shop.conversation.getByText('Here is your latte.')).toBeAttached()
  await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
  const release = await shop.holdRequests('**/agent')
  await shop.say(text)
  await expect(shop.conversation.getByText(text)).toBeInViewport()
  return { order: shop.flow('Place Order'), release }
}

/** The middle of what stands still, scrolled to when it is out of view */
async function aimAt(target: Locator) {
  await target.click({ trial: true })
  const { x, y, width, height } = (await target.boundingBox())!
  return [x + width / 2, y + height / 2] as const
}

/** Puts the mouse or a finger down there, and returns what lifts it. Only Chromium lets a test hold a finger down */
async function holdDown(page: Page, [x, y]: readonly [number, number], hasTouch: boolean) {
  if (!hasTouch) {
    await page.mouse.move(x, y)
    await page.mouse.down()
    return async () => page.mouse.up()
  }
  const session = await page.context().newCDPSession(page)
  await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  return async () => {
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
}

/** Runs in the page: it gets nothing more of an answer until the function that this returns is called */
async function holdWords() {
  // oxlint-disable-next-line typescript/unbound-method -- it is called on the reader below
  const { read } = ReadableStreamDefaultReader.prototype
  let release: (() => void) | undefined
  const released = new Promise<void>((resolve) => {
    release = resolve
  })
  // The page asks for the next piece when it has the one before, which was still under way
  await new Promise<void>((resolve) => {
    ReadableStreamDefaultReader.prototype.read = async function (
      this: ReadableStreamDefaultReader,
    ) {
      resolve()
      await released
      return read.call(this)
    }
  })
  return () => release?.()
}

const scroller = (page: Page) => page.locator('.conversation')

/** Leaves room for less than a long answer */
const makeLow = async (page: Page) =>
  page.setViewportSize({ width: page.viewportSize()!.width, height: 500 })

/** How many pixels of the conversation are below what is seen */
const belowView = async (page: Page) =>
  scroller(page).evaluate(
    ({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight,
  )

test(
  'a request in several steps ends in an order that the visitor places',
  { tag: '@mobile' },
  async ({ shop, page }, { project }) => {
    await expect(
      page.getByRole('main').getByText('Answered by a script that stands in for a model'),
    ).toBeVisible()
    await take(page, project.name, '01-start')

    await page.getByRole('button', { name: 'Order My Usual, but Large' }).click()
    const order = shop.flow('Place Order')
    await expect(order.getByRole('button', { name: 'Large Cappuccino' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    await expect(shop.conversation.getByText('Place the order when it looks right.')).toBeVisible()
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await expect(order.getByRole('heading')).toBeInViewport({ ratio: 1 })
    await take(page, project.name, '02-order')

    const isNarrow = await shop.inspector.isHidden()
    if (isNarrow) await shop.inspectorToggle.click()
    const calls = shop.inspector.getByRole('list', { name: 'Tool Calls' }).getByRole('listitem')
    await expect(calls).toHaveText([/find_usual_order\s*Done/, /order_place\s*Done/])
    await calls.first().getByText('find_usual_order').click()
    await expect(calls.first().locator('pre').last()).toContainText('"item": "cappuccino"')
    await expect(shop.inspector).toContainText('Asked for find_usual_order, order_place')
    await take(page, project.name, '03-inspector')
    if (isNarrow) await shop.inspectorToggle.click()

    await order.getByRole('button', { name: /^Place Order/ }).click()
    await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
  },
)

for (const height of [800, 500]) {
  test(`an order is read from its top, also when the model has spoken, ${height} pixels high`, async ({
    shop,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height })
    await shop.say('Order my usual, but large')
    const heading = shop.flow('Place Order').getByRole('heading')
    await expect(heading).toBeInViewport({ ratio: 1 })
    await expect(shop.conversation.getByText('Place the order when it looks right.')).toBeAttached()
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await expect(heading).toBeInViewport({ ratio: 1 })
    await page.reload()
    await expect(heading).toBeInViewport({ ratio: 1 })
  })
}

for (const place of ['scrolled to', 'at the end of the page']) {
  test(
    `what the model says leaves Place Order where it is, ${place}`,
    { tag: '@mobile' },
    async ({ shop, page, hasTouch }) => {
      const { order, speak } = await openOrder(shop, page)
      const button = order.getByRole('button', { name: /^Place Order/ })
      if (place === 'at the end of the page') {
        await scroller(page).evaluate((it) => {
          it.scrollTop = it.scrollHeight
        })
        await expect.poll(async () => belowView(page)).toBeLessThan(1)
      }
      const aim = await aimAt(button)
      const before = await button.boundingBox()
      await speak()
      expect(await button.boundingBox()).toEqual(before)
      await (hasTouch ? page.touchscreen.tap(...aim) : page.mouse.click(...aim))
      await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
    },
  )
}

test('a press on Place Order counts when the model speaks during it', async ({ shop, page }) => {
  const { order, speak } = await openOrder(shop, page)
  await page.mouse.move(...(await aimAt(order.getByRole('button', { name: /^Place Order/ }))))
  await page.mouse.down()
  await speak()
  await page.mouse.up()
  await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
})

test(
  'a menu that opens during a press is shown after it, and the press counts',
  { tag: '@mobile' },
  async ({ shop, page, hasTouch, browserName }) => {
    test.skip(hasTouch && browserName !== 'chromium', 'No finger can be held down here')
    const { order, release } = await askBelowOrder(shop, 'Show me the menu')
    const small = order.getByRole('button', { name: 'Small Latte' })
    const aim = await aimAt(small)
    const before = await small.boundingBox()
    const lift = await holdDown(page, aim, hasTouch)
    release()
    await expect(shop.conversation.getByText('Here is what we have today.')).toBeAttached()
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    expect(await small.boundingBox()).toEqual(before)
    const heading = shop.flow('Menu').getByRole('heading').first()
    await expect(heading).not.toBeInViewport()
    await lift()
    await expect(small).toHaveAttribute('aria-pressed', 'true')
    await expect(heading).toBeInViewport({ ratio: 1 })
  },
)

test('an answer that grows during a press moves nothing, and is followed after it', async ({
  shop,
  page,
}) => {
  // Room for the whole order above the lines that come before the words are held
  await page.setViewportSize({ width: 1280, height: 1350 })
  const { order, release } = await askBelowOrder(shop, 'Tell me about your coffee')
  release()
  await expect(shop.conversation.getByText(/Our coffee comes from/)).toBeAttached()
  const goOn = await page.evaluateHandle(holdWords)
  // Unlike the press on Place Order, this one leaves the order as high as it is
  const card = order.getByRole('button', { name: /^Mastercard/ })
  await page.mouse.move(...(await aimAt(card)))
  // The text is followed only for a visitor who is at the end
  expect(await belowView(page)).toBeLessThan(1)
  const before = await card.boundingBox()
  await page.mouse.down()
  await goOn.evaluate((speak) => speak())
  await expect(shop.conversation.getByText(/In winter we keep/)).toBeAttached()
  expect(await card.boundingBox()).toEqual(before)
  await page.mouse.up()
  await expect(card).toHaveAttribute('aria-pressed', 'true')
  await expect(shop.conversation.getByText(/That is all there is to say/)).toBeAttached({
    timeout: 15_000,
  })
  await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
  await expect.poll(async () => belowView(page)).toBeLessThan(1)
})

test(
  'an order that is refused says why in view, also after a press on what is disabled',
  { tag: '@mobile' },
  async ({ shop, page, hasTouch }) => {
    await makeLow(page)
    const { order, speak } = await openOrder(shop, page)
    await speak()
    let refuse: (() => void) | undefined
    const refused = new Promise<void>((resolve) => {
      refuse = resolve
    })
    await page.route('**/api/orders', async (route) => {
      await refused
      await route.fulfill({ status: 500, json: {} })
    })
    const place = order.getByRole('button', { name: /^Plac/ })
    await place.click()
    await expect(place).toHaveAttribute('aria-busy', 'true')
    const discard = order.getByRole('button', { name: 'Discard' })
    await expect(discard).toBeDisabled()
    await discard.scrollIntoViewIfNeeded()
    const { x, y, width, height } = (await discard.boundingBox())!
    const aim = [x + width / 2, y + height / 2] as const
    await (hasTouch ? page.touchscreen.tap(...aim) : page.mouse.click(...aim))
    refuse?.()
    const refusal = order.getByRole('alert')
    await expect(refusal).toContainText('The shop cannot be reached.')
    await expect(refusal).toBeInViewport({ ratio: 1 })
    await shop.expectProblem(/cannot be reached|status of 500|: 500$/)
  },
)

test(
  'a menu and a question come into view below an order',
  { tag: '@mobile' },
  async ({ shop }) => {
    const { release } = await askBelowOrder(shop, 'Show me the menu')
    release()
    await expect(shop.flow('Menu').getByRole('heading').first()).toBeInViewport({ ratio: 1 })
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await shop.say('A cappuccino with cinnamon, please')
    await expect(
      shop.conversation.getByRole('button', { name: 'With a Cinnamon Roll' }),
    ).toBeInViewport({ ratio: 1 })
  },
)

test(
  'a long answer without a Flow is followed while it grows',
  { tag: '@mobile' },
  async ({ shop, page }) => {
    await makeLow(page)
    await shop.say('Tell me about your coffee')
    // More than the window holds is still to come
    await expect(shop.conversation.getByText(/The cold brew stands/)).toBeVisible()
    await expect.poll(async () => belowView(page)).toBeLessThan(1)
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'true')
    await expect(shop.conversation.getByText(/That is all there is to say/)).toBeVisible({
      timeout: 15_000,
    })
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await expect.poll(async () => belowView(page)).toBeLessThan(1)
  },
)

test(
  'a visitor who has scrolled up during a long answer stays there',
  { tag: '@mobile' },
  async ({ shop, page }) => {
    await makeLow(page)
    await shop.say('Tell me about your coffee')
    await expect(shop.conversation.getByText(/Our coffee comes from/)).toBeVisible()
    // A word that comes before the page has heard of the scrolling takes the visitor back to the end
    const goOn = await page.evaluateHandle(holdWords)
    await scroller(page).evaluate(async (it) => {
      while (it.scrollTop > 0) {
        // oxlint-disable-next-line no-await-in-loop -- one after the other
        await new Promise((resolve) => {
          it.addEventListener('scroll', resolve, { once: true })
          it.scrollTop = 0
        })
      }
    })
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'true')
    await goOn.evaluate((release) => release())
    await expect(shop.conversation.getByText(/That is all there is to say/)).toBeAttached({
      timeout: 15_000,
    })
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    expect(await scroller(page).evaluate(({ scrollTop }) => scrollTop)).toBe(0)
  },
)

test('the answer appears while it is written', async ({ shop }) => {
  // Every length the newest answer had on the page
  const lengths = shop.conversation.evaluate(
    (log) =>
      new Promise<number[]>((resolve) => {
        const seen: number[] = []
        const observer = new MutationObserver(() => {
          const text = [...log.querySelectorAll('.message-assistant')].at(-1)?.textContent ?? ''
          if (!text.includes('You usually have')) return
          seen.push(text.length)
          if (!text.endsWith('croissant.')) return
          observer.disconnect()
          resolve(seen)
        })
        observer.observe(log, { childList: true, characterData: true, subtree: true })
      }),
  )
  await shop.say('What Is My Usual?')
  await expect(shop.conversation).toHaveAttribute('aria-busy', 'true')
  expect(new Set(await lengths).size).toBeGreaterThan(3)
  await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
  await expect(shop.conversation.locator('.message-assistant').last()).toBeInViewport({ ratio: 1 })
  await expect(shop.conversation.getByRole('article')).toHaveCount(0)
})

test('an order that the visitor has not seen is not placed for them', async ({ shop }) => {
  await shop.say('Order a latte and place it right away')
  const calls = shop.inspector.getByRole('list', { name: 'Tool Calls' }).getByRole('listitem')
  await expect(calls).toHaveText([/order_place\s*Done/, /send_event\s*Refused/])
  const order = shop.flow('Place Order')
  await expect(order.getByRole('button', { name: /^Place Order/ })).toBeVisible()

  await shop.say('Yes, please')
  await expect(order.getByRole('heading', { name: /^Order \d+ Was Placed$/ })).toBeVisible()
  await expect(shop.conversation.getByText('Your order is on its way.')).toBeVisible()
})

test(
  'a press during a slow answer counts at once, and the answer goes on',
  { tag: '@mobile' },
  async ({ shop, page }, { project }) => {
    await shop.say('Order a large latte')
    const order = shop.flow('Place Order')
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await shop.say('Tell me about your coffee')
    await expect(shop.conversation.getByText(/Our coffee comes from/)).toBeVisible()
    const small = order.getByRole('button', { name: 'Small Latte' })
    // With the key, as the order moves up while the answer grows and Playwright clicks only what stands still
    await small.press('Enter')
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'true')
    await expect(small).toHaveAttribute('aria-pressed', 'true')
    await expect(order.getByRole('button', { name: 'Place Order: $4.25' })).toBeVisible()
    await take(page, project.name, '04-answering')

    await expect(
      shop.conversation.getByText(/That is all there is to say about it\.$/),
    ).toBeVisible({ timeout: 15_000 })
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await expect(shop.conversation.getByRole('alert')).toHaveCount(0)
  },
)

test(
  'Stop ends the answer, and the message that waited goes out',
  { tag: '@mobile' },
  async ({ shop, page }, { project }) => {
    const stop = page.getByRole('button', { name: 'Stop' })
    await expect(stop).toHaveCount(0)
    await shop.say('Tell me about your coffee')
    const answer = shop.conversation.getByText(/Our coffee comes from/)
    await expect(answer).toBeVisible()
    await stop.click()
    await expect(shop.conversation.getByText('You stopped the answer.')).toBeInViewport()
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await expect(stop).toHaveCount(0)
    const said = await answer.textContent()
    expect(said).not.toContain('That is all')
    await take(page, project.name, '05-stopped')
    await expect(answer).toHaveText(said!)

    await shop.say('Tell me about your coffee')
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'true')
    await shop.say('Show me the menu')
    await expect(shop.message).toHaveValue('Show me the menu')
    await expect(page.getByText('Goes out when this answer is finished.')).toBeVisible()
    await take(page, project.name, '06-waiting')
    await stop.click()
    await expect(shop.flow('Menu')).toBeVisible()
    await expect(shop.message).toHaveValue('')
    await expect(shop.conversation.getByText('Here is what we have today.')).toBeVisible()
    await expect(shop.conversation.getByText(/That is all there is to say/)).toHaveCount(0)
    const aborted = expect.stringMatching(abortedAnswer)
    expect(shop.problems.splice(0)).toEqual([aborted, aborted])
  },
)

test(
  'New Chat ends the answer and the message that waits, and the model gets nothing of the old one',
  { tag: '@mobile' },
  async ({ shop, page }) => {
    const bodies: { threadId: string; messages: { content: string }[]; context: object[] }[] = []
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/agent') bodies.push(request.postDataJSON())
    })
    await shop.say('Order a large latte')
    await expect(shop.flow('Place Order')).toBeVisible()
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await shop.say('Tell me about your coffee')
    await expect(shop.conversation.getByText(/Our coffee comes from/)).toBeVisible()
    await shop.say('Show me the menu')
    await expect(page.getByText('Goes out when this answer is finished.')).toBeVisible()

    await shop.newChat.click()
    await shop.expectStartPage()
    // The model would have said more by now
    await page.waitForTimeout(500)
    await shop.expectStartPage()
    await shop.expectProblem(abortedAnswer)

    const old = bodies.splice(0)
    expect(old.at(-1)!.messages.length).toBeGreaterThan(1)
    await shop.say('What Is My Usual?')
    await expect(shop.conversation.getByText(/You usually have/)).toBeVisible()
    const [first] = bodies
    expect(first!.messages).toEqual([
      expect.objectContaining({ role: 'user', content: 'What Is My Usual?' }),
    ])
    expect(first!.context).toEqual([{ description: 'flows', value: '[]' }])
    expect(old.map(({ threadId }) => threadId)).not.toContain(first!.threadId)
    expect(JSON.stringify(bodies.map(({ messages }) => messages))).not.toMatch(/large latte|coffee/)
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await page.reload()
    await expect(shop.conversation.getByText(/You usually have/)).toBeVisible()
    expect((await shop.feed())[0]).toBe('What Is My Usual?')
  },
)

test(
  'the next message can be typed during an answer, without going back to the field',
  { tag: '@mobile' },
  async ({ shop, page }) => {
    await shop.message.click()
    await page.keyboard.type('Tell me about your coffee')
    await page.keyboard.press('Enter')
    await expect(shop.conversation.getByText(/Our coffee comes from/)).toBeVisible()
    await page.keyboard.type('Show me the menu')
    await expect(shop.message).toHaveValue('Show me the menu')
    await page.keyboard.press('Enter')
    await expect(page.getByText('Goes out when this answer is finished.')).toBeVisible()
    await expect(shop.flow('Menu')).toBeVisible({ timeout: 15_000 })
    await expect(shop.message).toBeFocused()
  },
)

test('a request that the shop cannot meet is a question, and an answer opens the order', async ({
  shop,
  page,
}, { project }) => {
  await shop.say('A cappuccino with cinnamon, please')
  const choices = shop.conversation.getByRole('list', { name: 'Choices' })
  await expect(choices.getByRole('button')).toHaveText([
    'With Caramel Syrup',
    'With Vanilla Syrup',
    'With a Cinnamon Roll',
  ])
  await expect(shop.conversation.getByRole('article')).toHaveCount(0)
  await expect(page.getByPlaceholder('Or say it in your own words')).toBeVisible()
  await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')

  await take(page, project.name, '07-question')

  const requests = shop.watchRequests()
  await choices.getByRole('button', { name: 'With Vanilla Syrup' }).click()
  await expect(
    shop.flow('Place Order').getByRole('button', { name: 'Cappuccino Extras: Vanilla Syrup' }),
  ).toBeVisible()
  expect(requests).toEqual(['GET /api/customer'])
  expect((await shop.feed()).slice(-2)).toEqual(['With Vanilla Syrup', '[Place Order]'])
  await page.getByText('We do not have cinnamon').evaluate((said) => said.scrollIntoView())
  await take(page, project.name, '08-question-answered')
})

test(
  'an order that the model asked to cancel ends as its tracker, which is the last thing in the feed',
  { tag: '@mobile' },
  async ({ shop, page }, { project }) => {
    const order = await shop.order()
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await shop.makeLatest(order)
    // Beside a tracker the model opens a question of its own, and keywords would send it to the tracker
    await shop.track(order)
    const dialog = await shop.cancelInWords()
    await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(dialog).toBeHidden()
    await expect(
      shop.flow('Track Order').getByRole('heading', { name: 'Cancelled' }),
    ).toBeInViewport()
    await expect(shop.strip(/^Order \d+ Was Cancelled/)).toBeAttached()
    expect(await shop.feed()).toEqual([
      'Order a large latte',
      '[Place Order]',
      'Here is your latte.',
      'cancel my order',
      'Please say yes in the window, and I will leave it to you.',
      '[Track Order]',
    ])
    await take(page, project.name, '09-cancelled')
  },
)

test('the endpoint answers one step, and leaves the tools of the page to the page', async ({
  shop,
  page,
}) => {
  const bodies: string[] = []
  page.on('response', (response) => {
    if (new URL(response.url()).pathname !== '/agent') return
    void response.text().then((text) => bodies.push(text))
  })
  await shop.say('Order a large latte')
  await expect(shop.conversation.getByText('Here is your latte.')).toBeVisible()
  await expect.poll(() => bodies.length).toBe(2)
  expect(bodies[0]).toContain('"toolCallName":"order_place"')
  expect(bodies[0]).not.toContain('Here is')
  expect(bodies[1]).toContain('RUN_FINISHED')
})
