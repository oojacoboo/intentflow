import type { ReactNode } from 'react'

export interface StatusTextProps {
  /** "Preparing" */
  status: string
  /** What it means for the customer */
  children: ReactNode
}

/** How things stand, in words on a printed block. A change is read out */
export function StatusText({ status, children }: StatusTextProps) {
  return (
    <div className="status-text" aria-live="polite">
      <h3>{status}</h3>
      <p>{children}</p>
    </div>
  )
}
