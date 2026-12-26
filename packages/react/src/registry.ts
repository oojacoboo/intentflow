import { FlowDefinitionError } from '@intentflow/core'
import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

/** Renders one Flow. It takes no props; it reads the Flow through the hooks */
export type FlowComponent = ComponentType | LazyExoticComponent<ComponentType>

/** The component for the Flow of each intent this client can render */
export interface ClientRegistry {
  readonly intentIds: readonly string[]
  get(intentId: string): FlowComponent | undefined
  /** Lets a component whose import failed be imported again */
  reload(intentId: string): void
}

/** Maps intentIds to components, which may be `React.lazy` components; throws when an entry cannot work */
export function createClientRegistry(components: Record<string, FlowComponent>): ClientRegistry {
  const entries = new Map(
    Object.entries(components).map(([intentId, component]) => {
      if (!/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/.test(intentId)) {
        throw new FlowDefinitionError(
          intentId,
          'registry',
          'the key must be an intentId, such as "order.place"',
        )
      }
      if (!isComponent(component)) {
        throw new FlowDefinitionError(intentId, 'registry', 'must be a React component')
      }
      return [intentId, createEntry(component)]
    }),
  )
  return {
    intentIds: [...entries.keys()],
    get: (intentId) => entries.get(intentId)?.component,
    reload: (intentId) => entries.get(intentId)?.reload?.(),
  }
}

interface RegistryEntry {
  component: FlowComponent
  reload?: () => void
}

type Loader = () => Promise<{ default: ComponentType }>

function createEntry(component: FlowComponent): RegistryEntry {
  const load = loaderOf(component)
  if (!load) return { component }

  let hasFailed = false
  const loadAgain: Loader = async () => {
    try {
      return await load()
    } catch (error) {
      hasFailed = true
      throw error
    }
  }
  const entry: RegistryEntry = {
    component: lazy(loadAgain),
    reload() {
      // A component that did load is kept, because replacing it would reset every instance of it
      if (!hasFailed) return
      hasFailed = false
      entry.component = lazy(loadAgain)
    },
  }
  return entry
}

/**
 * The import function of a `React.lazy` component that has not started to load
 *
 * React keeps a failed import for good and has no public way to repeat it, so this reads the field
 * that every React version since 17 stores the function in. If that changes, the component still
 * renders and only the retry of a failed import stops working.
 */
function loaderOf(component: FlowComponent): Loader | undefined {
  const { _payload: payload } = component as {
    _payload?: { _status?: unknown; _result?: unknown }
  }
  // oxlint-disable-next-line no-underscore-dangle
  const { _status: status, _result: result } = payload ?? {}
  return status === -1 && typeof result === 'function' ? (result as Loader) : undefined
}

function isComponent(value: unknown): boolean {
  return (
    typeof value === 'function' ||
    // What memo, forwardRef and lazy return
    (typeof value === 'object' && value !== null && '$$typeof' in value && !('props' in value))
  )
}
