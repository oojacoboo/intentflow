import { useFlowError } from '@intentflow/react'
import { Card, type CardProps } from '../../components/card.tsx'
import { Problem } from '../../components/problem.tsx'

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
