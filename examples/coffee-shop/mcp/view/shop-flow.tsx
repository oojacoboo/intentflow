import type { FlowHostContainerProps } from '@intentflow/react'
import { useEffect, useLayoutEffect, useRef } from 'react'
import { CloseButton } from '../../components/close-button.tsx'

/** A Flow in an MCP host. The page has no room for an overlay, so one takes the place of what it covers */
export function ShopFlow(props: FlowHostContainerProps) {
  if (props.displayMode !== 'inline') return <Covering {...props} />
  return <article aria-label={props.accessibilityLabel}>{props.children}</article>
}

/** view.css hides the Flows above it, for as long as it is there */
function Covering({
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
  // Runs once this is out of the page, so what opened it is visible again and can have focus
  useEffect(
    () => () => {
      if (document.hasFocus() && openerRef.current instanceof HTMLElement) openerRef.current.focus()
    },
    [],
  )

  return (
    <article ref={articleRef} className="covering" aria-label={accessibilityLabel} tabIndex={-1}>
      {dismissable && <CloseButton accessibilityLabel="Close" onPress={() => void onDismiss()} />}
      {children}
    </article>
  )
}
