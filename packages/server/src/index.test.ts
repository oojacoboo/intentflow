import { expect, test } from 'vitest'
import * as server from './index.ts'

test('loads outside a browser and exports the public API', () => {
  expect(typeof document).toBe('undefined')
  expect(Object.keys(server).toSorted()).toEqual(['agentInstructions', 'createAgentHandler'])
})

// @ts-expect-error Vite replaces this call; TypeScript has no type for it
const sources = import.meta.glob(
  ['./**/*.ts', '!./**/*.test.ts', '!./**/*.test-d.ts', '!./testing/**'],
  { query: '?raw', import: 'default', eager: true },
) as Record<string, string>

test('no source file needs Node', () => {
  expect(Object.keys(sources)).toContain('./agui.ts')
  const nodeOnly = /['"]node:|\b(process|Buffer|__dirname|__filename|require|setImmediate)\b\s*[.(]/
  expect(Object.entries(sources).filter(([, source]) => nodeOnly.test(source))).toEqual([])
})

test('only the AG-UI binding imports AG-UI', () => {
  const importers = Object.entries(sources).filter(([, source]) =>
    /from '(@ag-ui\/|rxjs)/.test(source),
  )
  expect(importers.map(([path]) => path)).toEqual(['./agui.ts'])
})

test('nothing is kept between two requests: the only object that a module holds is a schema', () => {
  const held =
    /^(?:export )?(?:(?:let|var) (\w+)|const (\w+)(?:: [^=]+)? = (?:new |\[|\{|Object|create))/gm
  const names = Object.entries(sources).flatMap(([path, source]) =>
    [...source.matchAll(held)].map(([, variable, constant]) => `${path} ${variable ?? constant}`),
  )
  expect(names).toEqual(['./ai-sdk/tools.ts noInput'])
})
