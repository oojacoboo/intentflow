import type { Aside, AsideStorage } from '@intentflow/coffee-shop/web/answers.ts'
import { openKept } from './device-storage.ts'

/** Keeps the asides on the device, as the client keeps its conversation */
export async function openAsides(): Promise<AsideStorage> {
  const none: readonly Aside[] = []
  const { initial, keep } = await openKept('coffee-shop.asides', none)
  return { initial, keep: (asides) => keep(() => asides) }
}
