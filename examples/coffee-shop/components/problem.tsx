import type { ReactNode } from 'react'
import { Cross, HandDrawnFrame } from './marks.tsx'

/** Tells the customer in red pen what went wrong, and reads it out. On white only */
export function Problem({ children }: { children: ReactNode }) {
  return (
    <div className="problem" role="alert">
      <HandDrawnFrame pen="red" />
      <Cross />
      <p>{children}</p>
    </div>
  )
}
