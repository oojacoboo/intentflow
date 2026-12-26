import { browseMenuFlow } from '@intentflow/coffee-shop/flows/menu/browse/definition.ts'
import { cancelOrderFlow } from '@intentflow/coffee-shop/flows/order/cancel/definition.ts'
import { placeOrderFlow } from '@intentflow/coffee-shop/flows/order/place/definition.ts'
import { trackOrderFlow } from '@intentflow/coffee-shop/flows/order/track/definition.ts'
import { createClientRegistry } from '@intentflow/react'
import { BrowseMenu } from './browse-menu.tsx'
import { CancelOrder } from './cancel-order.tsx'
import { PlaceOrder } from './place-order.tsx'
import { TrackOrder } from './track-order.tsx'

/** The React Native component of each Flow */
export const components = createClientRegistry({
  [browseMenuFlow.intentId]: BrowseMenu,
  [placeOrderFlow.intentId]: PlaceOrder,
  [trackOrderFlow.intentId]: TrackOrder,
  [cancelOrderFlow.intentId]: CancelOrder,
})
