import type { FlowClient } from '@intentflow/react'
import { openKept } from './device-storage.ts'

/** What the customer opened or collapsed by hand, which outlasts the app like the Flows it is about */
export interface CollapseChoices {
  /** As they were when the app started, by instanceId */
  initial: Readonly<Record<string, boolean>>
  keep: (instanceId: string, isCollapsed: boolean) => void
  forget: (instanceId: string) => void
  /** For a new chat, in which none of these Flows is */
  clear: () => void
}

/** Without a storage that answers, a choice lasts as long as the app is open */
export async function openChoices(client: FlowClient): Promise<CollapseChoices> {
  const none: Record<string, boolean> = {}
  const { initial, keep } = await openKept('coffee-shop.collapsed', none)
  const choices = new Map(Object.entries(initial))

  const save = () =>
    keep(() => {
      const { flows } = client.getState()
      const live = [...choices].filter(([id]) => flows.some(({ instanceId }) => instanceId === id))
      return Object.fromEntries(live)
    })

  return {
    initial,
    keep(instanceId, isCollapsed) {
      choices.set(instanceId, isCollapsed)
      save()
    },
    forget(instanceId) {
      if (choices.delete(instanceId)) save()
    },
    clear() {
      choices.clear()
      save()
    },
  }
}
