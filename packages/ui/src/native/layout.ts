import { createContext, useContext } from 'react'
import type { ViewStyle } from 'react-native'

/** Whether an element is laid out in a row */
export const InsideRowContext = createContext(false)

/**
 * What every primitive's own style comes on top of
 *
 * CSS lets everything in a row shrink to fit and React Native nothing, so long text would run off the
 * screen. In a column it stays off: React Native has no minimum height that keeps the content whole.
 */
export function useBox(): ViewStyle | undefined {
  return useContext(InsideRowContext) ? shrinks : undefined
}

const shrinks: ViewStyle = { flexShrink: 1 }

export const row: ViewStyle = { flexDirection: 'row' }

export const fill: ViewStyle = { flex: 1 }
