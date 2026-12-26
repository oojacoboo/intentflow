import type { SpinnerProps } from '../types.ts'
import { ariaAttributes } from './accessibility.ts'
import { BaseStyle } from './base-style.tsx'
import { toCss } from './style.ts'

const diameters = { small: 20, large: 36 } as const

export function Spinner(props: SpinnerProps) {
  const { size = 'small', color = '$primary', accessibilityLabel = 'Loading' } = props
  const attributes = ariaAttributes({ ...props, accessibilityLabel })
  return (
    <>
      <BaseStyle />
      <span
        {...attributes}
        role={attributes.role ?? 'status'}
        className="if-box if-spinner"
        style={toCss({ width: diameters[size], height: diameters[size], color })}
      />
    </>
  )
}

/** The spinner's drawing alone, for a control that announces its own progress */
export function SpinnerRing() {
  return (
    <span
      aria-hidden="true"
      className="if-box if-spinner"
      style={toCss({ width: diameters.small, height: diameters.small })}
    />
  )
}
