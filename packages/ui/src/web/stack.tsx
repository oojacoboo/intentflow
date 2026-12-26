import { cssValue } from '../css-value.ts'
import type { StackProps } from '../types.ts'
import { ariaAttributes } from './accessibility.ts'
import { BaseStyle } from './base-style.tsx'
import { toCss } from './style.ts'

export function Stack({ direction = 'column', children, ...props }: StackProps) {
  return (
    <>
      <BaseStyle />
      <div
        {...ariaAttributes(props)}
        className="if-box if-stack"
        style={{ flexDirection: cssValue('direction', direction), ...toCss(props) }}
      >
        {children}
      </div>
    </>
  )
}

export function XStack(props: Omit<StackProps, 'direction'>) {
  return <Stack {...props} direction="row" />
}

export function YStack(props: Omit<StackProps, 'direction'>) {
  return <Stack {...props} direction="column" />
}
