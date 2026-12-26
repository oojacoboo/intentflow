import { FlowRenderer, useCollapsedFlows, useIntentFlow } from '@intentflow/react'
import { forgetChoice, keepChoice, readChoices } from './readme-choices.test.fixture.ts'

export function Feed() {
  const { flows, messages } = useIntentFlow()
  const { isCollapsed, hasStrip, toggle } = useCollapsedFlows({
    initial: readChoices(),
    onToggle: keepChoice,
    onForget: forgetChoice,
  })
  return messages.map((message) => {
    if (message.role !== 'flow') return <p key={message.id}>{message.text}</p>
    const { instanceId } = message
    const flow = flows.find((candidate) => candidate.instanceId === instanceId)
    if (!flow) return null
    // A receipt stays as it is
    const mayCollapse = flow.status !== 'done'
    const showsStrip = mayCollapse && hasStrip(instanceId)
    const isHidden = mayCollapse && isCollapsed(instanceId)
    // Not message.id, which is a new one when the Flow moves to the end
    return (
      <article key={instanceId}>
        {showsStrip && (
          <button type="button" aria-expanded={!isHidden} onClick={() => toggle(instanceId)}>
            {flow.title}
          </button>
        )}
        <div hidden={isHidden}>
          <FlowRenderer instanceId={instanceId} />
        </div>
      </article>
    )
  })
}
