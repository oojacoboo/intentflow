import { useState } from 'react'
import type { DraftLine } from '../../shop/order.ts'

/**
 * The one line of an order whose extras are open, by its position
 *
 * A line has no id, so what is open goes along when a line above it is removed, by a button or by words.
 */
export function useOpenExtras(lines: readonly DraftLine[]) {
  const [position, setPosition] = useState<number | null>(null)
  const [before, setBefore] = useState(lines)
  if (before !== lines) {
    setBefore(lines)
    if (position !== null && lines.length < before.length) {
      setPosition(positionAfter(position, before, lines))
    }
  }
  return [position, setPosition] as const
}

function positionAfter(
  position: number,
  before: readonly DraftLine[],
  lines: readonly DraftLine[],
): number | null {
  const removed = before.findIndex((line, index) => !isSameLine(line, lines[index]))
  if (position === removed) return null
  return position > removed ? position - 1 : position
}

const isSameLine = (line: DraftLine, other: DraftLine | undefined): boolean =>
  JSON.stringify(line) === JSON.stringify(other)
