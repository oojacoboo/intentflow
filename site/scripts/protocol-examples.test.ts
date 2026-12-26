import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { EventSchemas, RunAgentInputSchema } from '@ag-ui/core/schemas'
import {
  clarifyPayloadSchema,
  ERROR_CODES,
  errorStatus,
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

/** The schema that an example has to fit, by the fields it has */
function schemaOf(example: Json): Schema {
  if ('threadId' in example && 'messages' in example) return RunAgentInputSchema
  if ('code' in example && 'category' in example) return flowErrorPayloadSchema
  if (typeof example['type'] === 'string') return EventSchemas
  if ('revision' in example) return flowSnapshotSchema
  return clarifyPayloadSchema
}

/** Every JSON value in the code blocks of a page: whole blocks, streams and HTTP bodies */
function examplesIn(page: string): Json[] {
  return [...page.matchAll(/^```(json|text|http)\n([^]*?)^```$/gm)].flatMap(
    ([, language, code = '']): Json[] => {
      if (language === 'json') return [JSON.parse(code)]
      if (language === 'http')
        return code
          .split('\n\n')
          .slice(1, 2)
          .map((body) => JSON.parse(body))
      return [...code.matchAll(/^data: (.*)$/gm)].map(([, json = '']) => JSON.parse(json))
    },
  )
}

test.each(['overview', 'transport', 'errors'])(
  'the examples in %s.md are valid messages',
  (name) => {
    const examples = examplesIn(read(name))
    expect(examples.length).toBeGreaterThan(0)
    const problems = examples.flatMap((example) => {
      const { error } = schemaOf(example).safeParse(example)
      return error ? [{ example, issues: error.issues }] : []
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
