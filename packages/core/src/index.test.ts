import { expect, test } from 'vitest'
import * as core from './index.ts'

test('loads outside a browser and exports the public API', () => {
  expect(typeof document).toBe('undefined')
  expect(Object.keys(core).toSorted()).toEqual([
    'DISPLAY_MODES',
    'ERROR_CODES',
    'FlowDefinitionError',
    'FlowError',
    'SNAPSHOT_VERSION',
    'acceptedEvents',
    'applyEvent',
    'applyPatch',
    'assertPropsSchema',
    'canAccept',
    'checkPermissions',
    'clarifyPayloadSchema',
    'createToolNameMap',
    'defineFlow',
    'dropNullOptionals',
    'errorStatus',
    'flowErrorPayloadSchema',
    'flowSnapshotSchema',
    'matchesState',
    'parseClientEvent',
    'parseHandlerResult',
    'parsePermissions',
    'restoreFromSnapshot',
    'restoreMachine',
    'startMachine',
    'stateMeta',
    'takesPayload',
    'toIssues',
    'toPayloadSchema',
    'toToolInputSchema',
    'toolName',
  ])
})
