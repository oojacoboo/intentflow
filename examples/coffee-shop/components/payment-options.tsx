import { useId } from 'react'
import { Handwriting } from './handwriting.tsx'
import { PrintedBox } from './marks.tsx'

export interface PaymentOption {
  id: string
  label: string
  note?: string
}

export interface PaymentOptionsProps {
  options: readonly PaymentOption[]
  selectedId: string | null
  /** The one that was just refused */
  declinedId?: string | null
  disabled?: boolean
  onSelect: (id: string) => void
}

/** The ways to pay, each with a printed box that the hand checks */
export function PaymentOptions({
  options,
  selectedId,
  declinedId = null,
  disabled,
  onSelect,
}: PaymentOptionsProps) {
  return (
    <fieldset className="payment-options">
      <legend>Pay With</legend>
      {options.map((option, position) => (
        <PaymentRow
          key={option.id}
          option={option}
          position={position}
          isSelected={option.id === selectedId}
          isDeclined={option.id === declinedId}
          disabled={disabled}
          onSelect={onSelect}
        />
      ))}
    </fieldset>
  )
}

interface PaymentRowProps {
  option: PaymentOption
  position: number
  isSelected: boolean
  isDeclined: boolean
  disabled?: boolean
  onSelect: (id: string) => void
}

function PaymentRow({
  option: { id, label, note },
  position,
  isSelected,
  isDeclined,
  disabled,
  onSelect,
}: PaymentRowProps) {
  const labelId = useId()
  const remarkId = useId()
  return (
    <button
      type="button"
      className="payment-option"
      // The remark says more about the option and is not part of its name
      aria-labelledby={labelId}
      aria-describedby={isDeclined || note ? remarkId : undefined}
      aria-pressed={isSelected}
      disabled={disabled}
      onClick={() => onSelect(id)}
    >
      <PrintedBox mark={isSelected ? 'check' : undefined} variant={position} />
      <span className="payment-option-text">
        <span id={labelId}>{label}</span>
        {isDeclined ? (
          <span id={remarkId} className="payment-option-declined">
            <Handwriting>Declined</Handwriting>
          </span>
        ) : (
          note && (
            <span id={remarkId} className="payment-option-note">
              {note}
            </span>
          )
        )}
      </span>
    </button>
  )
}
