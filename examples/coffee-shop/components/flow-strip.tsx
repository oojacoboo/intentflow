import type { Ref } from 'react'
import { CheckMark, PlusMinus, ShopMark } from './marks.tsx'
import { isSecondPress } from './second-press.ts'

export interface FlowStripProps {
  ref?: Ref<HTMLButtonElement>
  title: string
  /** What became of it, in a sentence or two */
  line?: string
  isDone: boolean
  hasProblem: boolean
  isCollapsed: boolean
  /** The id of the element that it opens and collapses */
  controls: string
  onPress: () => void
}

/** The one line that is left of a card further up in the conversation. A press opens the card below it */
export function FlowStrip({
  ref,
  title,
  line,
  isDone,
  hasProblem,
  isCollapsed,
  controls,
  onPress,
}: FlowStripProps) {
  return (
    <div className="flow-strip">
      <button
        ref={ref}
        type="button"
        aria-expanded={!isCollapsed}
        aria-controls={controls}
        onClick={(event) => {
          if (!isSecondPress(event)) onPress()
        }}
      >
        <StripText title={title} line={line} isDone={isDone} />
        <ShopMark />
        <PlusMinus isMinus={!isCollapsed} />
      </button>
      {/* The card that would read the problem out is hidden while it is collapsed */}
      <output className="visually-hidden">{isCollapsed && hasProblem && line}</output>
    </div>
  )
}

/** What a card leaves behind that nobody can open any more */
export function FlowEnd(text: StripTextProps) {
  return (
    <div className="flow-strip">
      <output>
        <StripText {...text} />
        <ShopMark />
      </output>
    </div>
  )
}

type StripTextProps = Pick<FlowStripProps, 'title' | 'line' | 'isDone'>

const StripText = ({ title, line, isDone }: StripTextProps) => (
  <>
    {isDone && <CheckMark />}
    <span className="flow-strip-text">
      <span className="flow-strip-title">{title}</span>{' '}
      {line && <span className="flow-strip-line">{line}</span>}
    </span>
  </>
)
