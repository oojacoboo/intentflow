import type { ReactNode } from 'react'
import type { ListProps } from '../types.ts'
import { ariaAttributes } from './accessibility.ts'
import { BaseStyle } from './base-style.tsx'
import { toCss } from './style.ts'

export function List<Entry>(props: ListProps<Entry>) {
  const { items, renderItem, keyExtractor, ordered = false, accessibilityRole = 'list' } = props
  const attributes = {
    // Safari drops the list semantics of a list drawn without markers unless the role is explicit
    ...ariaAttributes({ ...props, accessibilityRole }),
    className: 'if-box if-list',
    style: toCss({ gap: '$2' }, props),
  }
  const entries = items.map((entry, index) => (
    <li key={keyExtractor ? keyExtractor(entry, index) : index}>
      {renderItem ? renderItem(entry, index) : (entry as ReactNode)}
    </li>
  ))
  return (
    <>
      <BaseStyle />
      {ordered ? <ol {...attributes}>{entries}</ol> : <ul {...attributes}>{entries}</ul>}
    </>
  )
}
