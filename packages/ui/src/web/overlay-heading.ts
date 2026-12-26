import { createContext } from 'react'

/** Lets a heading name the overlay it is in; returns what to call when the heading goes away */
export const OverlayHeadingContext = createContext<
  ((heading: HTMLElement) => () => void) | undefined
>(undefined)
