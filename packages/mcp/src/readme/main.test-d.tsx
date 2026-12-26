import { mountFlowView } from '@intentflow/mcp/view'
import {
  createClientRegistry,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
} from '@intentflow/react'
import { bookingFlow } from './booking-flow.test-d.ts'

function Booking() {
  const { guests, table } = useFlowProps<typeof bookingFlow>()
  const { matches, pending } = useFlowState<typeof bookingFlow>()
  const dispatch = useFlowDispatch<typeof bookingFlow>()
  const error = useFlowError()
  if (matches('booked')) return <p>Your table is booked. See you tonight.</p>
  return (
    <>
      <h2>Table for {guests}</h2>
      <p>{table}</p>
      {error && <p role="alert">{error.message}</p>}
      <button disabled={pending} onClick={() => void dispatch('CONFIRM')}>
        Book Table
      </button>
    </>
  )
}

mountFlowView({
  flows: [bookingFlow],
  registry: createClientRegistry({ 'table.book': Booking }),
})
