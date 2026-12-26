import type { DisplayMode } from '@intentflow/core'
import { createContext, useContext } from 'react'
import { useWindowDimensions } from 'react-native'
import { cardWidth, gutter, largestScale, modalWidth } from './design.ts'

/** What a card is in: the conversation, or an overlay */
export const PlaceContext = createContext<DisplayMode>('inline')

/**
 * How much room a card has, measured in its own text as the web page does
 *
 * `narrow` is a phone, `tight` a small phone or larger text, `stacked` is large text on a phone: what is
 * beside each other goes below each other. What is drawn outside the card names its place itself.
 */
export function useLayout(givenPlace?: DisplayMode) {
  const placeAround = useContext(PlaceContext)
  const place = givenPlace ?? placeAround
  const { width: window, fontScale } = useWindowDimensions()
  const isWide = place === 'sheet' || place === 'fullscreen'
  const width = isWide
    ? window
    : Math.min(window - 2 * gutter, place === 'modal' ? modalWidth : cardWidth)
  const room = width / fontScale
  const isNarrow = room <= 384
  return {
    place,
    /** Of what is as high or wide as the text in it */
    scale: Math.min(fontScale, largestScale),
    isNarrow,
    isTight: room <= 320,
    isStacked: room <= 256,
    /** Between the paddings of the card */
    innerWidth: width - 2 * (isNarrow ? 16 : 24),
  }
}
