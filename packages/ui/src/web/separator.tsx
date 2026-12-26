import type { SeparatorProps } from '../types.ts'
import { ariaAttributes } from './accessibility.ts'
import { BaseStyle } from './base-style.tsx'
import { toCss } from './style.ts'

export function Separator(props: SeparatorProps) {
  return (
    <>
      <BaseStyle />
      <hr {...ariaAttributes(props)} className="if-box if-separator" style={toCss(props)} />
    </>
  )
}
