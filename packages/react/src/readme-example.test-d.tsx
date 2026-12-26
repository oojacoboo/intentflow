import {
  createAgUiClient,
  createClientRegistry,
  FlowHost,
  IntentFlowProvider,
  useFlow,
  useFlowDispatch,
  useFlowError,
  useFlowProps,
  useFlowState,
  useIntentFlow,
} from '@intentflow/react'
import { useState } from 'react'
import type { orderFlow as placeOrderFlow } from './order-flow.test.fixture.ts'

function PlaceOrder() {
  const { drink, paymentMethods } = useFlowProps<typeof placeOrderFlow>()
  const { context, matches, can, pending } = useFlowState<typeof placeOrderFlow>()
  const dispatch = useFlowDispatch<typeof placeOrderFlow>()
  const { followUp, invokeFollowUp } = useFlow()
  const error = useFlowError()

  if (matches('confirmed')) {
    return (
      <section>
        <p>Order {context.orderId} is on its way.</p>
        {followUp && <button onClick={() => void invokeFollowUp()}>{followUp.label}</button>}
      </section>
    )
  }
  return (
    <section>
      <h2>{drink}</h2>
      {paymentMethods.map(({ id, label }) => (
        <label key={id}>
          <input
            type="radio"
            checked={context.paymentId === id}
            onChange={() => void dispatch({ type: 'SELECT_PAYMENT', id })}
          />
          {label}
        </label>
      ))}
      {error && <p role="alert">{error.message}</p>}
      <button disabled={pending || !can('CONFIRM')} onClick={() => void dispatch('CONFIRM')}>
        Place Order
      </button>
    </section>
  )
}

const client = createAgUiClient({ url: '/agent' })
const registry = createClientRegistry({ 'order.place': PlaceOrder })

function Chat() {
  const { messages, isAnswering, clarification, errors, prompt, stop } = useIntentFlow()
  const [text, setText] = useState('')
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        setText('')
        void prompt(text)
      }}
    >
      {messages.map((message) => message.role !== 'flow' && <p key={message.id}>{message.text}</p>)}
      {clarification && <p>{clarification.message}</p>}
      {errors[''] && <p role="alert">{errors[''].message}</p>}
      <input aria-label="Message" value={text} onChange={(event) => setText(event.target.value)} />
      <button>Send</button>
      {isAnswering && (
        <button type="button" onClick={() => void stop()}>
          Stop
        </button>
      )}
    </form>
  )
}

export function App() {
  return (
    <IntentFlowProvider client={client} registry={registry}>
      <Chat />
      <FlowHost />
    </IntentFlowProvider>
  )
}
