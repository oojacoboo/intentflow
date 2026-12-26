import { Ring } from './marks.tsx'
import { isStrayPress } from './second-press.ts'

export interface Option<Id extends string> {
  id: Id
  label: string
  /** Printed below the label, such as a price */
  note?: string
  /** What a screen reader says instead of both, such as "Large Latte" */
  accessibilityLabel?: string
}

export interface OptionStripProps<Id extends string> {
  /** What the options are of, for a screen reader */
  label: string
  options: readonly Option<Id>[]
  selectedId: Id
  disabled?: boolean
  /** Position of the strip among others, so that rings below each other differ */
  position?: number
  onSelect: (id: Id) => void
}

/** A printed strip of options, with a ring drawn round the chosen one */
export function OptionStrip<Id extends string>({
  label,
  options,
  selectedId,
  disabled,
  position = 0,
  onSelect,
}: OptionStripProps<Id>) {
  return (
    <fieldset className="option-strip" aria-label={label}>
      {options.map((option, index) => (
        <button
          key={option.id}
          type="button"
          className="option"
          aria-label={option.accessibilityLabel}
          aria-pressed={option.id === selectedId}
          disabled={disabled}
          onClick={(event) => {
            if (!isStrayPress(event)) onSelect(option.id)
          }}
        >
          {option.label}
          {option.note && <span className="option-note">{option.note}</span>}
          {option.id === selectedId && <Ring variant={position + index + 2} />}
        </button>
      ))}
    </fieldset>
  )
}
