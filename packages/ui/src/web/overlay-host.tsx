import type { ReactNode } from 'react'
import type { OverlayHostProps } from '../types.ts'

/** Does nothing: a browser draws every overlay where it is written. React Native needs a host */
export function OverlayHost({ children }: OverlayHostProps): ReactNode {
  return children
}
