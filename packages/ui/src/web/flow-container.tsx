'use client'

import { type SyntheticEvent, useCallback, useLayoutEffect, useRef, useState } from 'react'
import type { CloseButtonProps, FlowContainerProps } from '../types.ts'
import { BaseStyle } from './base-style.tsx'
import { Button } from './button.tsx'
import { OverlayHeadingContext } from './overlay-heading.ts'
import { closeOverlay, openOverlay, restoreOverlay } from './overlay-stack.ts'

// The longest gap between the two clicks of a double click on common systems
const gestureMilliseconds = 500

/** Presents a Flow in its display mode: in place, or as an overlay above the page */
export function FlowContainer(props: FlowContainerProps) {
  if (props.displayMode !== 'inline') return <Overlay {...props} />
  return <div data-intentflow-instance={props.instanceId}>{props.children}</div>
}

function Overlay({
  displayMode,
  dismissable,
  onDismiss,
  instanceId,
  accessibilityLabel,
  closeLabel = 'Close',
  closeButton: CloseButton = DefaultCloseButton,
  children,
}: FlowContainerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const isDismissing = useRef(false)
  const openedAt = useRef(-Infinity)
  const pressBeganOnBackdrop = useRef(false)
  const [headings, setHeadings] = useState<readonly HTMLElement[]>([])

  // A layout effect closes the dialog while it is still in the document, which is what lets the
  // browser return focus to the element that had it before
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return undefined
    openOverlay(dialog)
    openedAt.current = performance.now()
    return () => closeOverlay(dialog)
  }, [])

  // The browser drops a dialog from its top layer when React moves its node, but leaves it open
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (dialog?.open && !dialog.matches(':modal')) restoreOverlay(dialog)
  })

  const registerHeading = useCallback((heading: HTMLElement) => {
    setHeadings((others) => [...others, heading].toSorted(byDocumentPosition))
    return () => setHeadings((others) => others.filter((other) => other !== heading))
  }, [])

  function requestDismiss() {
    if (isDismissing.current) return
    const endOfGesture = new Promise((resolve) => {
      setTimeout(resolve, gestureMilliseconds)
    })
    const outcome = Promise.resolve(onDismiss())
    isDismissing.current = true
    void outcome
      .finally(() => endOfGesture)
      .finally(() => {
        isDismissing.current = false
      })
  }

  function handleCancel(event: SyntheticEvent<HTMLDialogElement>) {
    // The browser closes the dialog whatever happens to a cancel event it marks as not cancelable,
    // so that press is handled when the close event arrives
    if (event.target !== event.currentTarget || !event.cancelable) return
    event.preventDefault()
    if (dismissable) requestDismiss()
  }

  // Browsers close a dialog without asking on a repeated Escape, and a form with method="dialog"
  // closes it too; the owner decides when it goes, so it is shown again until then
  function handleClose(event: SyntheticEvent<HTMLDialogElement>) {
    const dialog = event.currentTarget
    if (event.target !== dialog || dialog.open) return
    if (restoreOverlay(dialog) && dismissable) requestDismiss()
  }

  return (
    <>
      <BaseStyle />
      {/* oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- Escape is the backdrop's key, and arrives as a cancel event */}
      <dialog
        ref={dialogRef}
        className={`if-box if-dialog if-dialog-${displayMode}`}
        closedby={dismissable ? undefined : 'none'}
        data-intentflow-instance={instanceId}
        aria-label={accessibilityLabel}
        aria-labelledby={accessibilityLabel === undefined ? headings[0]?.id : undefined}
        onCancel={handleCancel}
        onClose={handleClose}
        // The panel covers the dialog's box, so an event on the dialog itself is on its backdrop
        onMouseDown={(event) => {
          // The second click of a double click on what opened the overlay lands on its backdrop
          const isOpeningGesture = performance.now() - openedAt.current < gestureMilliseconds
          // So does that of one on content that made the overlay smaller, and `detail` counts it as the second
          const isSecondClick = event.detail > 1
          pressBeganOnBackdrop.current =
            event.target === event.currentTarget && !isOpeningGesture && !isSecondClick
        }}
        onClick={(event) => {
          const isBackdropPress =
            pressBeganOnBackdrop.current && event.target === event.currentTarget
          if (isBackdropPress && dismissable) requestDismiss()
        }}
      >
        <div className="if-box if-dialog-panel">
          {dismissable && (
            <div className="if-dialog-close">
              <CloseButton accessibilityLabel={closeLabel} onPress={requestDismiss} />
            </div>
          )}
          <OverlayHeadingContext value={registerHeading}>{children}</OverlayHeadingContext>
        </div>
      </dialog>
    </>
  )
}

function DefaultCloseButton(props: CloseButtonProps) {
  return (
    <Button variant="ghost" {...props}>
      ×
    </Button>
  )
}

function byDocumentPosition(first: Node, second: Node) {
  return first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1
}
