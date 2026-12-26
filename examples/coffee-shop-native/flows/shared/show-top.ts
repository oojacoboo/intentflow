import { createContext } from 'react'

/** Scrolls the conversation to the top of the Flow it is called in. An overlay has nothing to scroll to */
export const ShowTopContext = createContext<() => void>(() => {})
