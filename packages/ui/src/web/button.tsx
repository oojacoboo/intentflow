'use client'

import type { ButtonProps } from '../types.ts'
import { buttonBase, buttonVariants } from '../variants.ts'
import { ariaAttributes } from './accessibility.ts'
import { BaseStyle } from './base-style.tsx'
import { SpinnerRing } from './spinner.tsx'
import { toCss } from './style.ts'

export function Button(props: ButtonProps) {
  const {
    variant = 'primary',
    onPress,
    disabled = false,
    loading = false,
    selected,
    children,
  } = props
  return (
    <>
      <BaseStyle />
      <button
        {...ariaAttributes(props)}
        type="button"
        className="if-box if-button"
        style={toCss(buttonBase, buttonVariants[variant], props)}
        disabled={disabled}
        // The disabled attribute would take keyboard focus away for good
        aria-disabled={loading || undefined}
        aria-busy={loading || undefined}
        aria-pressed={selected}
        onClick={(event) => {
          takeFocus(event.currentTarget)
          if (!loading) onPress?.()
        }}
      >
        {loading && <SpinnerRing />}
        {children}
      </button>
    </>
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
