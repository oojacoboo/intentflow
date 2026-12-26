import { WhiteBox } from './card.tsx'
import { Handwriting, tiltOfLine } from './handwriting.tsx'

export interface OrderedLine {
  quantity: number
  /** "Latte, large" */
  description: string
  /** Printed below it, "with honey and oat milk" */
  note?: string
  /** As text, "$9.50" */
  amount: string
}

/** The lines of an order that is settled, on a printed block */
export function OrderedLines({ lines }: { lines: readonly OrderedLine[] }) {
  return (
    <ul className="ordered-lines" aria-label="Items">
      {lines.map(({ quantity, description, note, amount }, position) => (
        // oxlint-disable-next-line react/no-array-index-key -- the lines have no id and stay where they are
        <li key={position}>
          <WhiteBox>
            <Handwriting tilt={tiltOfLine(position)}>{quantity}</Handwriting>
          </WhiteBox>
          <span className="ordered-lines-name">
            {`×\u00a0${description}`}
            {note && <span className="ordered-lines-note">{note}</span>}
          </span>
          <span className="ordered-lines-amount">{amount}</span>
        </li>
      ))}
    </ul>
  )
}
