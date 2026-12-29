import type { ComponentProps } from 'react'
import { ButtonBox, PrintedBox } from './marks.tsx'
import { isSecondPress } from './second-press.ts'

/** A ghost crosses itself out under the pointer, as it takes something away. A link leads somewhere */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'link' | 'destructive'

export interface ButtonProps extends Omit<ComponentProps<'button'>, 'className'> {
  variant?: ButtonVariant
  /** Printed in front of the words: a plus, or a box for the hand to check once it is pressed */
  icon?: 'box' | 'plus'
  /** While what it does is under way: the hand checks the box, and a press does nothing */
  busy?: boolean
}

/** The second half of a double press does nothing, as many of these buttons do something else by then */
export function Button({
  variant = 'primary',
  icon,
  busy = false,
  type = 'button',
  onClick,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      {...props}
      type={type}
      className={`button button-${variant}`}
      // The disabled attribute would take keyboard focus away for good
      aria-disabled={busy || undefined}
      aria-busy={busy || undefined}
      onClick={(event) => {
        // Enter in a field presses the submit button too, and whoever writes there goes on writing
        if (type !== 'submit' || event.detail > 0) takeFocus(event.currentTarget)
        // Counted while it is busy too: a key that is held goes on to what has focus after that
        const isSecond = (busy || onClick !== undefined) && isSecondPress(event)
        // A submit button would send its form
        if (busy) event.preventDefault()
        else if (onClick && !isSecond) onClick(event)
      }}
    >
      <Icon icon={busy ? 'box' : icon} variant={variant} isDrawing={busy} />
      <span>{children}</span>
    </button>
  )
}

/** Safari gives a pressed button no focus, and what an overlay covers gets it back only if it had it */
function takeFocus(button: HTMLButtonElement) {
  if (button.matches(':focus')) return
  // A ring is for the keyboard. TypeScript does not know the option yet
  const quietly: FocusOptions & { focusVisible: boolean } = {
    focusVisible: false,
    preventScroll: true,
  }
  button.focus(quietly)
}

interface IconProps {
  icon?: 'box' | 'plus'
  variant: ButtonVariant
  isDrawing: boolean
}

function Icon({ icon, variant, isDrawing }: IconProps) {
  if (icon === undefined) return null
  if (icon === 'plus') {
    return (
      <svg className="button-icon" viewBox="0 0 16 16" aria-hidden="true">
        <path d="M8 2V14M2 8H14" />
      </svg>
    )
  }
  if (variant === 'primary') return <ButtonBox isDrawing={isDrawing} />
  const mark = variant === 'destructive' ? 'cross' : 'check'
  return <PrintedBox mark={isDrawing ? mark : undefined} isDrawing={isDrawing} variant={1} />
}
