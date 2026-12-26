import { createClientRegistry } from '@intentflow/react'
import { BrowseMenu, browseMenuFlow } from './menu/browse/index.ts'
import { CancelOrder, cancelOrderFlow } from './order/cancel/index.ts'
import { PlaceOrder, placeOrderFlow } from './order/place/index.ts'
import { TrackOrder, trackOrderFlow } from './order/track/index.ts'

/** The definitions, with which the client predicts the result of an event */
export const definitions = [browseMenuFlow, placeOrderFlow, trackOrderFlow, cancelOrderFlow]

/** The component of each Flow */
export const components = createClientRegistry({
  [browseMenuFlow.intentId]: BrowseMenu,
  [placeOrderFlow.intentId]: PlaceOrder,
  [trackOrderFlow.intentId]: TrackOrder,
  [cancelOrderFlow.intentId]: CancelOrder,
})
