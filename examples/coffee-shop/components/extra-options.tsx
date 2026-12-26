import type { ExtraId } from '../shop/menu.ts'
import { PrintedBox } from './marks.tsx'
import { isStrayPress } from './second-press.ts'

export interface ExtraOption {
  id: ExtraId
  label: string
  /** Printed below the label, "+$0.75"; only where it costs something */
  note?: string
  /** What a screen reader says instead of both, "Oat Milk, $0.75 more" */
  accessibilityLabel: string
}

export interface ExtraOptionsProps {
  /** What they go into, for a screen reader */
  label: string
  options: readonly ExtraOption[]
  selectedIds: readonly ExtraId[]
  disabled?: boolean
  /** Which line it belongs to, so that no two hand-drawn marks are the same */
  position: number
  onToggle: (id: ExtraId) => void
}

/** What can go into a drink, each with a printed box that the hand checks */
export function ExtraOptions({
  label,
  options,
  selectedIds,
  disabled,
  position,
  onToggle,
}: ExtraOptionsProps) {
  return (
    <fieldset className="extra-options" aria-label={label}>
      {options.map(({ id, label: name, note, accessibilityLabel }, index) => {
        const isSelected = selectedIds.includes(id)
        return (
          <button
            key={id}
            type="button"
            className="extra-option"
            aria-label={accessibilityLabel}
            aria-pressed={isSelected}
            disabled={disabled}
            onClick={(event) => {
              if (!isStrayPress(event)) onToggle(id)
            }}
          >
            <PrintedBox mark={isSelected ? 'check' : undefined} variant={position + index} />
            <span>
              {name}
              {note && <span className="extra-option-note">{note}</span>}
            </span>
          </button>
        )
      })}
    </fieldset>
  )
}
