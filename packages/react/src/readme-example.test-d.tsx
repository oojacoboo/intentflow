import { keywordMatcher } from '@intentflow/core/runtime'
import {
  createClientRegistry,
  createFlowClient,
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
import { Question } from './readme-question.test.fixture.tsx'
import { shop, type PlaceOrderFlow } from './shop.test.fixture.ts'

function PlaceOrder() {
  const { drink, paymentMethods } = useFlowProps<PlaceOrderFlow>()
  const { context, matches, can, pending } = useFlowState<PlaceOrderFlow>()
  const dispatch = useFlowDispatch<PlaceOrderFlow>()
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

const client = createFlowClient({ registry: shop, matcher: keywordMatcher() })
const components = createClientRegistry({ 'order.place': PlaceOrder })

function Chat() {
  const { messages, isAnswering, errors, prompt, stop } = useIntentFlow()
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
      <Question />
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
    <IntentFlowProvider client={client} registry={components}>
      <Chat />
      <FlowHost />
    </IntentFlowProvider>
  )
}
