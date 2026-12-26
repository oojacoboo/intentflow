import { useFlow } from '@intentflow/react'
import { useRef, useState } from 'react'
import { gestureMilliseconds } from '../../components/second-press.ts'

/** What the finished Flow suggests next, opened once for each press however often it is clicked */
export function useFollowUp() {
  const { followUp, invokeFollowUp } = useFlow()
  const [isOpening, setIsOpening] = useState(false)
  const openedAt = useRef(-Infinity)

  async function open() {
    if (isOpening || performance.now() - openedAt.current < gestureMilliseconds) return
    openedAt.current = performance.now()
    setIsOpening(true)
    await invokeFollowUp()
    setIsOpening(false)
  }

  return { label: followUp?.label, isOpening, open }
}
