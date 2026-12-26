import { expect, test } from 'vitest'
import * as server from './index.ts'

test('loads outside a browser and exports the public API', () => {
  expect(typeof document).toBe('undefined')
  expect(Object.keys(server).toSorted()).toEqual([
    'HydrationError',
    'createAgentHandler',
    'createFlowServer',
    'createLocalAgent',
    'createMemoryStore',
    'createRegistry',
    'createWording',
    'defineEventHandlers',
    'defineHydrator',
    'defineIntent',
    'embeddingMatcher',
    'hasConsequences',
    'hybridMatcher',
    'keywordMatcher',
    'openingHasConsequences',
    'runAgent',
  ])
})

// @ts-expect-error Vite replaces this call; TypeScript has no type for it
const sources = import.meta.glob(['./**/*.ts', '!./**/*.test.ts', '!./**/*.test-d.ts'], {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>

test('no source file needs Node', () => {
  expect(Object.keys(sources)).toContain('./engine.ts')
  const nodeOnly = /['"]node:|\b(process|Buffer|__dirname|__filename|require|setImmediate)\b\s*[.(]/
  expect(Object.entries(sources).filter(([, source]) => nodeOnly.test(source))).toEqual([])
})

test('only the AG-UI binding imports AG-UI', () => {
  const importers = Object.entries(sources).filter(([, source]) =>
    /from '(@ag-ui\/|rxjs)/.test(source),
  )
  expect(importers.map(([path]) => path)).toEqual(['./agui.ts'])
})
