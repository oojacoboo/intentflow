import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { EventSchemas, RunAgentInputSchema } from '@ag-ui/core/schemas'
import {
  CLARIFY_EVENT,
  clarifyPayloadSchema,
  CLIENT_MESSAGE_KEY,
  clientMessageSchema,
  ERROR_CODES,
  errorStatus,
  FLOW_ACTIVITY_TYPE,
  FLOW_ERROR_EVENT,
  FlowError,
  flowErrorPayloadSchema,
  flowSnapshotSchema,
} from '@intentflow/core'
import { expect, test } from 'vitest'

type Json = Record<string, unknown>
type Schema = {
  safeParse: (value: unknown) => { success: boolean; error?: { issues: unknown[] } | undefined }
}

const read = (name: string) =>
  readFileSync(resolve(import.meta.dirname, `../../docs/protocol/${name}.md`), 'utf8')

/** Fills the snapshots of which a page shows only a few fields */
const snapshot = {
  v: 1,
  instanceId: 'order-1',
  intentId: 'order.place',
  title: 'Place Order',
  revision: 1,
  status: 'active',
  state: 'reviewing',
  context: {},
  tags: [],
  events: [],
  props: {},
  displayMode: 'inline',
  dismissable: true,
  updatedAt: '2026-01-01T09:00:00.000Z',
}

function eventChecks(event: Json): [Schema, unknown][] {
  const checks: [Schema, unknown][] = [[EventSchemas, event]]
  if (event['activityType'] === FLOW_ACTIVITY_TYPE)
    checks.push([flowSnapshotSchema, event['content']])
  if (event['name'] === FLOW_ERROR_EVENT) checks.push([flowErrorPayloadSchema, event['value']])
  if (event['name'] === CLARIFY_EVENT) checks.push([clarifyPayloadSchema, event['value']])
  return checks
}

/** The schemas that an example has to fit, by the fields it has */
function checksOf(example: Json): [Schema, unknown][] {
  if ('threadId' in example && 'messages' in example) {
    const message = (example['forwardedProps'] as Json | undefined)?.[CLIENT_MESSAGE_KEY]
    return [
      [RunAgentInputSchema, example],
      ...(message ? [[clientMessageSchema, message] as [Schema, unknown]] : []),
    ]
  }
  if ('code' in example && 'category' in example) return [[flowErrorPayloadSchema, example]]
  if (typeof example['type'] === 'string') return eventChecks(example)
  if ('revision' in example) return [[flowSnapshotSchema, { ...snapshot, ...example }]]
  return [[clarifyPayloadSchema, example]]
}

/** Every JSON value in the code blocks of a page: whole blocks, streams, HTTP bodies and curl commands */
function examplesIn(page: string): Json[] {
  return [...page.matchAll(/^```(json|text|http|sh)\n([^]*?)^```$/gm)].flatMap(
    ([, language, code = '']): Json[] => {
      if (language === 'json') return [JSON.parse(code)].flat()
      if (language === 'http')
        return code
          .split('\n\n')
          .slice(1, 2)
          .map((body) => JSON.parse(body))
      const pattern = language === 'text' ? /^data: (.*)$/gm : /--data '([^]*?)'/g
      return [...code.matchAll(pattern)].map(([, json = '']) => JSON.parse(json))
    },
  )
}

test.each(['overview', 'messages', 'transport', 'errors'])(
  'the examples in %s.md are valid messages',
  (name) => {
    const examples = examplesIn(read(name))
    expect(examples.length).toBeGreaterThan(0)
    const problems = examples.flatMap(checksOf).flatMap(([schema, value]) => {
      const { error } = schema.safeParse(value)
      return error ? [{ value, issues: error.issues }] : []
    })
    expect(problems).toEqual([])
  },
)

test('errors.md has every code with its category, status and whether it is recoverable', () => {
  const rows = read('errors')
    .split(/^### /m)
    .flatMap((section) =>
      [...section.matchAll(/^\| `([A-Z_]+)`\s*\| (\d+)\s*\| (yes|no)\s*\|/gm)].map(
        ([, code, status, recoverable]) => ({
          code,
          category: section.split('\n')[0]!.toLowerCase(),
          status: Number(status),
          recoverable: recoverable === 'yes',
        }),
      ),
    )
  const known = ERROR_CODES.map((code) => {
    const { category, recoverable } = new FlowError(code, 'Failed')
    return { code, category, status: errorStatus(code), recoverable }
  })
  expect(rows.toSorted((a, b) => a.code!.localeCompare(b.code!))).toEqual(
    known.toSorted((a, b) => a.code.localeCompare(b.code)),
  )
})
