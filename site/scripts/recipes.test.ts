import { expect, test } from 'vitest'
import { parseDocument } from './document.ts'
import { checkRecipes, recipesIn, recipesOf } from './recipes.ts'

test('reads the recipes of a Makefile', () => {
  const makefile = `
SHELL := /bin/bash
.PHONY: check
check:           ## Check
check: check-types lint
start-site : build
	@echo not: this
`
  expect([...recipesOf(makefile)]).toEqual(['check', 'start-site'])
})

test.each([
  ['make init    # once: builds', ['init']],
  ['WEB_PORT=5000 MCP_PORT=5002 make start', ['start']],
  ['make build && make test-e2e spec=order', ['build', 'test-e2e']],
  ['$ make check-types lint', ['check-types', 'lint']],
  ['make <recipe> [package=core]', []],
  ['make -C inf clean', []],
  ['cmake build', []],
  ['npm run make', []],
  ['make', []],
])('finds what "%s" runs', (command, recipes) => {
  expect(recipesIn(command)).toEqual(recipes)
})

test('reports a recipe that does not exist, in a shell block and in the text', () => {
  const document = parseDocument(
    'README.md',
    'Run `make strat`.\n\n```sh\ncd app\nmake start\nmake tset\n```\n\n```ts\nmake(nothing)\n```\n',
  )
  expect(checkRecipes(document, new Set(['start', 'test']))).toEqual([
    { path: 'README.md', line: 1, message: 'make strat: the Makefile has no such recipe' },
    { path: 'README.md', line: 6, message: 'make tset: the Makefile has no such recipe' },
  ])
})
