import type { CardProps } from '../types.ts'
import { cardBase, cardVariants } from '../variants.ts'
import { ariaAttributes } from './accessibility.ts'
import { BaseStyle } from './base-style.tsx'
import { toCss } from './style.ts'

export function Card(props: CardProps) {
  const { variant = 'default', children } = props
  return (
    <>
      <BaseStyle />
      <div
        {...ariaAttributes(props)}
        className="if-box if-stack"
        style={{ flexDirection: 'column', ...toCss(cardBase, cardVariants[variant], props) }}
      >
        {children}
      </div>
    </>
  )
}
