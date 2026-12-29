import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { abortedAnswer, expect, test } from './coffee-shop.ts'
import { programFolder } from './program-folder.ts'

/** The JSON input of each start of the program, oldest first */
async function readInputs() {
  const record = await readFile(join(programFolder, 'home', 'record.jsonl'), 'utf8')
  return record
    .trim()
    .split('\n')
    .flatMap((line) => {
      const { prompt } = JSON.parse(line) as { prompt?: string }
      return prompt === undefined ? [] : [JSON.parse(prompt) as Record<string, unknown>]
    })
}

test('after New Chat the program is given nothing of the old conversation', async ({ shop }) => {
  await shop.say('order and place a large latte')
  await expect(shop.flow('Place Order')).toBeVisible()
  await expect(shop.conversation).toHaveAttribute('aria-busy', 'false')
  // It writes until it is ended
  await shop.say('hang on a moment')
  await expect(shop.conversation.getByText('Let me think.')).toBeVisible()

  await shop.newChat.click()
  await shop.expectStartPage()
  await shop.say('good morning')
  await expect(shop.conversation.getByText('Hello.')).toBeVisible()
  expect(await shop.feed()).toEqual(['good morning', 'Hello.'])

  const inputs = await readInputs()
  expect(inputs.find(({ message }) => message === 'hang on a moment')).toMatchObject({
    earlier: [{ content: 'order and place a large latte' }, {}],
    screens: [{ tool: 'order_place' }],
  })
  expect(inputs.at(-1)).toEqual({ earlier: [], screens: [], message: 'good morning', steps: [] })
  await shop.expectProblem(abortedAnswer)
})
