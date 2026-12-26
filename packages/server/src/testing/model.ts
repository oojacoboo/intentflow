import { MockLanguageModelV4, simulateReadableStream } from 'ai/test'

type Options = NonNullable<ConstructorParameters<typeof MockLanguageModelV4>[0]>
type StreamResult = Extract<Options['doStream'], { stream: unknown }>
export type Part = StreamResult['stream'] extends ReadableStream<infer Chunk> ? Chunk : never
type FinishReason = Extract<Part, { type: 'finish' }>['finishReason']['unified']
export type Prompt = MockLanguageModelV4['doStreamCalls'][number]['prompt']

export const finish = (reason: FinishReason): Part => ({
  type: 'finish',
  finishReason: { unified: reason, raw: undefined },
  usage: {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  },
})

export const text = (...deltas: string[]): Part[] => [
  { type: 'text-start', id: 'text' },
  ...deltas.map((delta): Part => ({ type: 'text-delta', id: 'text', delta })),
  { type: 'text-end', id: 'text' },
]

/** What a provider signs, and wants back with the result of the tool that was thought about */
export const reasoning = (words: string): Part[] => [
  { type: 'reasoning-start', id: 'reasoning' },
  { type: 'reasoning-delta', id: 'reasoning', delta: words },
  {
    type: 'reasoning-end',
    id: 'reasoning',
    providerMetadata: { mock: { signature: `signed:${words}` } },
  },
]

let callCount = 0
/** A string is sent as the raw input, so it can be broken JSON */
export const call = (toolName: string, input: unknown = {}): Part => ({
  type: 'tool-call',
  toolCallId: `call-${(callCount += 1)}`,
  toolName,
  input: typeof input === 'string' ? input : JSON.stringify(input),
})

export type ScriptedStep = Part[] | ((prompt: Prompt) => Part[])

/** Answers each call with the next step; a step without an end stops or calls tools */
export function modelThat(...steps: ScriptedStep[]) {
  let position = 0
  return new MockLanguageModelV4({
    doStream: async ({ prompt }) => {
      const step = steps[position]
      position += 1
      if (!step) throw new Error('The model was called too often')
      const parts = typeof step === 'function' ? step(prompt) : step
      const hasEnd = parts.some(({ type }) => type === 'finish' || type === 'error')
      const reason = parts.some(({ type }) => type === 'tool-call') ? 'tool-calls' : 'stop'
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'stream-start', warnings: [] },
            ...parts,
            ...(hasEnd ? [] : [finish(reason)]),
          ] as Part[],
          initialDelayInMs: null,
          chunkDelayInMs: null,
        }),
      }
    },
  })
}
