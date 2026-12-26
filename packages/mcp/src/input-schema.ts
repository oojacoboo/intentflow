import type { JsonObjectSchema } from '@intentflow/core'

/** Tells the keyword matcher where to put the words it could not read; see the README of `@intentflow/server` */
const unreadKeyword = 'x-unread'

/** An input schema as a model may get it: some model providers refuse a tool with keywords they do not know */
export function forModel(schema: JsonObjectSchema): JsonObjectSchema {
  return JSON.parse(
    JSON.stringify(schema, (key, value: unknown) =>
      key === unreadKeyword && value === true ? undefined : value,
    ),
  ) as JsonObjectSchema
}
