import { FlowDefinitionError, toToolInputSchema, type FlowDefinition } from '../index.ts'
import type { FlowRegistry } from '../runtime/registry.ts'

/** JSON Schema of one Flow as an A2UI component */
export interface A2uiComponentSchema {
  type: 'object'
  title: string
  description: string
  allowedParents: string[]
  properties: Record<'component' | 'props' | 'state' | 'context', object>
  required: string[]
}

/** An A2UI v1.0 catalog document with one component per Flow */
export interface A2uiCatalog {
  $schema: string
  $id: string
  protocolVersion: '1.0'
  catalogId: string
  title: string
  components: Record<string, A2uiComponentSchema>
  functions: Record<string, never>
  $defs: { anyComponent: object; anyFunction: object }
}

const commonType = (name: 'DataBinding' | 'DynamicValue') => ({
  $ref: `common_types.json#/$defs/${name}`,
})

/** The A2UI component a host registers for a Flow: `order.place` becomes `OrderPlace` */
export function a2uiComponentName(intentId: string): string {
  const name = intentId
    .split(/[._]+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('')
  // A2UI keeps the name Surface for the container of every surface
  if (!/^[A-Z][A-Za-z0-9]*$/.test(name) || name === 'Surface') {
    throw new FlowDefinitionError(intentId, 'intentId', `"${name}" cannot name an A2UI component`)
  }
  return name
}

/** Describes every Flow of the registry; throws a FlowDefinitionError for one that A2UI cannot carry */
export function flowsToA2uiCatalog(registry: FlowRegistry, catalogId: string): A2uiCatalog {
  const intentIdByName = new Map<string, string>()
  const components: Record<string, A2uiComponentSchema> = {}
  for (const flow of registry.getFlows()) {
    const name = a2uiComponentName(flow.intentId)
    const taken = intentIdByName.get(name)
    if (taken !== undefined) {
      throw new FlowDefinitionError(
        flow.intentId,
        'intentId',
        `the A2UI component name "${name}" is already used by "${taken}"`,
      )
    }
    intentIdByName.set(name, flow.intentId)
    components[name] = toComponent(name, flow)
  }

  const references = Object.keys(components).map((name) => ({ $ref: `#/components/${name}` }))
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: catalogId,
    protocolVersion: '1.0',
    catalogId,
    title: registry.name,
    components,
    functions: {},
    $defs: {
      // JSON Schema does not allow an empty oneOf
      anyComponent: references.length > 0 ? { oneOf: references } : { not: {} },
      anyFunction: { not: {} },
    },
  }
}

function toComponent(name: string, flow: FlowDefinition): A2uiComponentSchema {
  return {
    type: 'object',
    title: flow.meta.title,
    description: flow.meta.description,
    allowedParents: ['Surface'],
    properties: {
      component: { const: name },
      // Under one key, because a Flow may have a prop named `id` or `component`. Not oneOf: a
      // binding is an object too, so it can match both
      props: { anyOf: [propsSchema(flow), commonType('DataBinding')] },
      state: commonType('DynamicValue'),
      context: commonType('DynamicValue'),
    },
    required: ['component', 'props', 'state', 'context'],
  }
}

function propsSchema({ intentId, schema }: FlowDefinition): unknown {
  const refuse = (reason: string): never => {
    throw new FlowDefinitionError(intentId, 'schema', `an A2UI catalog cannot hold it: ${reason}`)
  }
  let json: Record<string, unknown>
  try {
    json = toToolInputSchema(schema)
  } catch (error) {
    return refuse(error instanceof Error ? error.message : String(error))
  }
  const { $defs: definitions = {}, ...root } = json
  return inlineReferences(root, definitions as Record<string, object>, refuse)
}

/** Puts each named schema where it is used, because inside a catalog `#` no longer means the Flow's schema */
function inlineReferences(
  schema: unknown,
  definitions: Record<string, object>,
  refuse: (reason: string) => never,
  open: readonly string[] = [],
): unknown {
  if (Array.isArray(schema)) {
    return schema.map((member) => inlineReferences(member, definitions, refuse, open))
  }
  if (typeof schema !== 'object' || schema === null) return schema

  const { $ref: reference, ...siblings } = schema as Record<string, unknown>
  // A prop may itself be named `$ref`; its value is then a schema, not a string
  if (typeof reference !== 'string') {
    return Object.fromEntries(
      Object.entries(schema).map(([key, value]) => [
        key,
        inlineReferences(value, definitions, refuse, open),
      ]),
    )
  }
  if (reference === '#' || open.includes(reference)) return refuse('it is recursive')
  const name = reference
    .replace(/^#\/\$defs\//, '')
    .replaceAll('~1', '/')
    .replaceAll('~0', '~')
  const definition = Object.hasOwn(definitions, name)
    ? definitions[name]
    : refuse(`it has no definition for "${reference}"`)
  return inlineReferences({ ...definition, ...siblings }, definitions, refuse, [...open, reference])
}
