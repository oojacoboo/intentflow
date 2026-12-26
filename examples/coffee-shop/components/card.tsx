import { Children, type ReactNode, type Ref } from 'react'

export interface CardProps {
  ref?: Ref<HTMLDivElement>
  title: string
  /** What the shop printed under the title, on the blue */
  printed?: ReactNode
  /** What is on the white paper below; without it the card is all blue */
  children?: ReactNode
}

/** A solid printed block with the title, and white paper under it */
export function Card({ ref, title, printed, children }: CardProps) {
  return (
    <div ref={ref} className="card">
      <PrintedBlock>
        <h2 className="card-title">{title}</h2>
        {printed}
      </PrintedBlock>
      {Children.toArray(children).length > 0 && <div className="card-paper">{children}</div>}
    </div>
  )
}

/** Solid blue. Buttons on it turn white by themselves; the hand writes only in the white boxes */
export function PrintedBlock({ children }: { children: ReactNode }) {
  return <div className="printed-block">{children}</div>
}

/** What the print leaves white for the hand */
export function WhiteBox({ children }: { children: ReactNode }) {
  return <div className="white-box">{children}</div>
}

export interface CardActionsProps {
  /** Two buttons of the same weight, where there is room */
  sideBySide?: boolean
  children: ReactNode
}

/** The buttons at the end of a card */
export function CardActions({ sideBySide = false, children }: CardActionsProps) {
  return (
    <div className={`card-actions ${sideBySide ? 'card-actions-side-by-side' : ''}`}>
      {children}
    </div>
  )
}
