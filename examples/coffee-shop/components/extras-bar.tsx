import { useId, type ReactNode } from 'react'
import { Handwriting } from './handwriting.tsx'
import { PlusMinus } from './marks.tsx'
import { isSecondPress } from './second-press.ts'

export interface ExtrasBarProps {
  /** The drink that the extras go into */
  name: string
  /** What is in it, by name */
  chosen: readonly string[]
  isOpen: boolean
  disabled?: boolean
  onPress: () => void
  /** The extras to choose from, which join the bar when it is open */
  children: ReactNode
}

/** What goes into a drink of an order: printed "Extras", with the chosen ones written beside it */
export function ExtrasBar({ name, chosen, isOpen, disabled, onPress, children }: ExtrasBarProps) {
  const panelId = useId()
  return (
    <div className="extras">
      <button
        type="button"
        className="extras-bar"
        aria-label={`${name} Extras: ${chosen.join(', ') || 'None'}`}
        aria-expanded={isOpen}
        aria-controls={panelId}
        disabled={disabled}
        onClick={(event) => {
          if (!isSecondPress(event)) onPress()
        }}
      >
        <span className="extras-bar-label">Extras</span>
        <span className="extras-bar-chosen">
          {chosen.length > 0 && <Handwriting tilt={-1.5}>{chosen.join(', ')}</Handwriting>}
        </span>
        <PlusMinus isMinus={isOpen} />
      </button>
      <div id={panelId} hidden={!isOpen}>
        {children}
      </div>
    </div>
  )
}
