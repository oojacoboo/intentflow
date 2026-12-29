import type { FlowSnapshot } from '@intentflow/core'
import { useFlowError } from '@intentflow/react'
import type { Ref } from 'react'
import { Card, type CardProps } from '../../components/card.tsx'
import { FlowEnd, FlowStrip } from '../../components/flow-strip.tsx'
import { Problem } from '../../components/problem.tsx'
import { summaryOf } from './summary.ts'

/** The card of a Flow, with the last error at the top of its white paper */
export function FlowFrame({ children, ...card }: CardProps) {
  const error = useFlowError()
  return (
    <Card {...card}>
      {error && <Problem>{error.message}</Problem>}
      {children}
    </Card>
  )
}

export interface SummaryStripProps {
  ref?: Ref<HTMLButtonElement>
  snapshot: FlowSnapshot
  isCollapsed: boolean
  onToggle: () => void
}

/** What is left of a Flow's card while it is collapsed. The card is in the element with the Flow's id */
export function SummaryStrip({ ref, snapshot, isCollapsed, onToggle }: SummaryStripProps) {
  const { title, line, hasProblem = false } = summaryOf(snapshot)
  return (
    <FlowStrip
      ref={ref}
      title={title}
      line={line}
      isDone={snapshot.status === 'done'}
      hasProblem={hasProblem}
      isCollapsed={isCollapsed}
      controls={snapshot.instanceId}
      onPress={onToggle}
    />
  )
}

/** What became of a Flow whose card was closed */
export function EndedSummary({ snapshot }: Pick<SummaryStripProps, 'snapshot'>) {
  const { title, line, hasProblem = false } = summaryOf(snapshot)
  return <FlowEnd title={title} line={line} isDone={!hasProblem} />
}
