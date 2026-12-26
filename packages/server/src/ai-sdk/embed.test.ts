import { embeddingMatcher } from '@intentflow/core/runtime'
import { MockEmbeddingModelV4 } from 'ai/test'
import { expect, test } from 'vitest'
import { aiSdkEmbed } from '../ai-sdk.ts'
import { createShopRegistry } from '../testing/fixtures.ts'

const vocabulary = ['order', 'latte', 'menu', 'where', 'track']
const vectorOf = (text: string) =>
  vocabulary.map((word) => (text.toLowerCase().includes(word) ? 1 : 0))

const wordModel = (maxEmbeddingsPerCall: number | null) =>
  new MockEmbeddingModelV4({
    maxEmbeddingsPerCall,
    doEmbed: async ({ values }) => ({ embeddings: values.map(vectorOf), warnings: [] }),
  })

test('returns one vector for each text, in order, over as many calls as the model needs', async () => {
  const model = wordModel(2)
  const texts = ['a latte', 'the menu', 'where is it', 'track', 'an order']

  const vectors = await aiSdkEmbed(model)(texts)

  expect(vectors).toEqual(texts.map(vectorOf))
  expect(vectors.every((vector) => vector.length === vocabulary.length)).toBe(true)
  expect(model.doEmbedCalls.map(({ values }) => values)).toEqual([
    ['a latte', 'the menu'],
    ['where is it', 'track'],
    ['an order'],
  ])
})

test('passes the abort signal on, and rejects when the model fails', async () => {
  const { signal } = new AbortController()
  const model = wordModel(null)
  await aiSdkEmbed(model)(['a latte'], signal)
  expect(model.doEmbedCalls[0]?.abortSignal).toBe(signal)

  const failing = new MockEmbeddingModelV4({
    doEmbed: async () => {
      throw new Error('no quota')
    },
  })
  await expect(aiSdkEmbed(failing)(['a latte'])).rejects.toThrow('no quota')
})

test('drives embeddingMatcher, which refuses vectors of different dimensions', async () => {
  const { registry } = createShopRegistry()
  const input = {
    text: 'where is my order',
    messages: [],
    tools: registry.toToolDefinitions(),
  }

  const model = wordModel(null)
  const matcher = embeddingMatcher({ embed: aiSdkEmbed(model) })
  expect(await matcher.match(input)).toMatchObject({
    type: 'candidates',
    candidates: [{ intentId: 'order.track', confidence: 1 }, {}, {}],
  })

  const uneven = new MockEmbeddingModelV4({
    maxEmbeddingsPerCall: null,
    doEmbed: async ({ values }) => ({
      embeddings: values.map((_, position) => Array.from({ length: position + 1 }, () => 1)),
      warnings: [],
    }),
  })
  await expect(embeddingMatcher({ embed: aiSdkEmbed(uneven) }).match(input)).rejects.toThrow(
    'dimensions',
  )
})
