import type { LinkProps } from '../types.ts'
import { ariaAttributes } from './accessibility.ts'
import { BaseStyle } from './base-style.tsx'
import { toCss } from './style.ts'

export function Link(props: LinkProps) {
  const { href, target, children } = props
  return (
    <>
      <BaseStyle />
      <a
        {...ariaAttributes(props)}
        href={href}
        target={target}
        rel={target === '_blank' ? 'noopener noreferrer' : undefined}
        className="if-box if-link"
        style={toCss(props)}
      >
        {children}
      </a>
    </>
  )
}
