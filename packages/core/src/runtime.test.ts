import { expect, test } from 'vitest'
import * as core from './index.ts'
import * as runtime from './runtime.ts'

test('loads outside a browser and exports the public API', () => {
  expect(typeof document).toBe('undefined')
  expect(Object.keys(runtime).toSorted()).toEqual([
    'CLARIFY_TOOL',
    'DISMISS_TOOL',
    'EVENT_TOOL_PREFIX',
    'HydrationError',
    'MAXIMUM_SCREEN',
    'READING_FIELDS',
    'REPLACES_OVER_MCP',
    'askToDo',
    'askToOpen',
    'assertDelay',
    'awaitsParent',
    'clarificationSchema',
    'createFlowClient',
    'createFlowEngine',
    'createRegistry',
    'createRunner',
    'createWording',
    'defineEventHandlers',
    'defineHydrator',
    'defineIntent',
    'embeddingMatcher',
    'eventLabel',
    'hasConsequences',
    'hybridMatcher',
    'inputDoesNotFit',
    'isClearRefusal',
    'keywordMatcher',
    'leftOver',
    'notPossibleNow',
    'oneOfTools',
    'openingHasConsequences',
    'readClarification',
    'recordOf',
    'runHandler',
    'runHydrator',
    'shorten',
    'takeReading',
    'takeReplaces',
    'untilAborted',
    'withReading',
    'withReplaces',
    'withTimeLimit',
    'withoutDemands',
  ])
})

test('exports nothing that the root entry has too', () => {
  expect(Object.keys(runtime).filter((name) => name in core)).toEqual([])
})
