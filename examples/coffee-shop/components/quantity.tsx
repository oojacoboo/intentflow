import { WhiteBox } from './card.tsx'
import { Handwriting, tiltOfLine } from './handwriting.tsx'
import { isStrayPress } from './second-press.ts'

export interface QuantityBoxProps {
  /** What there is so much of, for a screen reader */
  name: string
  quantity: number
  /** Position of the box among others, so that numbers below each other are written differently */
  position: number
}

/** How many of an item, written by hand in the white box. A change is read out */
export function QuantityBox({ name, quantity, position }: QuantityBoxProps) {
  return (
    <div className="quantity-box">
      <WhiteBox>
        <span aria-live="polite">
          <Handwriting tilt={tiltOfLine(position)}>{quantity}</Handwriting>
          <span className="visually-hidden"> of {name}</span>
        </span>
      </WhiteBox>
    </div>
  )
}

export interface QuantityStepperProps {
  /** What the buttons change the quantity of, for a screen reader */
  name: string
  quantity: number
  maximum: number
  disabled?: boolean
  onChange: (quantity: number) => void
}

/** One fewer and one more, on a printed block */
export function QuantityStepper({
  name,
  quantity,
  maximum,
  disabled,
  onChange,
}: QuantityStepperProps) {
  return (
    <div className="quantity-stepper">
      <button
        type="button"
        aria-label={`One Fewer ${name}`}
        disabled={disabled}
        // The disabled attribute would take keyboard focus out of the card
        aria-disabled={quantity === 1 || undefined}
        onClick={(event) => {
          if (!isStrayPress(event) && quantity > 1) onChange(quantity - 1)
        }}
      >
        <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true">
          <path d="M2 8H14" />
        </svg>
      </button>
      <button
        type="button"
        aria-label={`One More ${name}`}
        disabled={disabled}
        aria-disabled={quantity === maximum || undefined}
        onClick={(event) => {
          if (!isStrayPress(event) && quantity < maximum) onChange(quantity + 1)
        }}
      >
        <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true">
          <path d="M8 2V14M2 8H14" />
        </svg>
      </button>
    </div>
  )
}
