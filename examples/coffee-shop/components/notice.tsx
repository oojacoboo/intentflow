import { Handwriting } from './handwriting.tsx'
import { Ring } from './marks.tsx'

/** Something the customer should know that is no problem. The hand puts a ring round the number in it */
export function Notice({ children }: { children: string }) {
  return (
    <output className="notice">
      <span className="notice-mark" aria-hidden="true">
        <Handwriting>{/\d+/.exec(children)?.[0] ?? '!'}</Handwriting>
        <Ring />
      </span>
      <span>{children}</span>
    </output>
  )
}
