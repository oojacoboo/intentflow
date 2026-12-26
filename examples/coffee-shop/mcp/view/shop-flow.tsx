import { useIntentFlow, type FlowHostContainerProps } from '@intentflow/react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { CloseButton } from '../../components/close-button.tsx'

/** A Flow in an MCP host. One that another Flow opened stands below it, as the page has no room for an overlay */
export function ShopFlow(props: FlowHostContainerProps) {
  const { flows } = useIntentFlow()
  const flow = flows.find(({ instanceId }) => instanceId === props.instanceId)
  if (flow?.parentInstanceId !== undefined) return <ChildFlow {...props} />
  return <article aria-label={props.accessibilityLabel}>{props.children}</article>
}

/** Takes focus while it is there, and closes with a button of its own as an overlay does on the web */
function ChildFlow({
  dismissable,
  onDismiss,
  accessibilityLabel,
  children,
}: FlowHostContainerProps) {
  const articleRef = useRef<HTMLElement>(null)
  const openerRef = useRef<Element>(null)

  useLayoutEffect(() => {
    openerRef.current = document.activeElement
    // Not when the user is in the conversation around this page
    if (document.hasFocus()) articleRef.current?.focus()
  }, [])
  useEffect(
    () => () => {
      if (document.hasFocus() && openerRef.current instanceof HTMLElement) openerRef.current.focus()
    },
    [],
  )

  return (
    <article ref={articleRef} className="child" aria-label={accessibilityLabel} tabIndex={-1}>
      {dismissable && <CloseButton accessibilityLabel="Close" onPress={() => void onDismiss()} />}
      {children}
    </article>
  )
}
