import { useIntentFlow, type FlowHostContainerProps } from '@intentflow/react'
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FocusEvent,
  type RefObject,
} from 'react'
import { CloseButton } from '../../components/close-button.tsx'
import { gestureMilliseconds } from '../../components/second-press.ts'

/**
 * A Flow in an MCP host. One that another Flow opened stands in its place until it closes, with a button for that
 *
 * The page has no room for an overlay. The Flow that is out of sight stays mounted, so that nothing it holds is lost.
 */
export function ShopFlow({
  instanceId,
  dismissable,
  onDismiss,
  accessibilityLabel,
  children,
}: FlowHostContainerProps) {
  const { flows, pending } = useIntentFlow()
  const parentId = flows.find((flow) => flow.instanceId === instanceId)?.parentInstanceId
  const isChild = parentId !== undefined
  const hasChild = flows.some(({ parentInstanceId }) => parentInstanceId === instanceId)
  const [wasCovered, setWasCovered] = useState(false)
  // A child that ended before it was drawn has left no last look
  const isHearing = wasCovered && !hasChild && (pending[instanceId] ?? []).some(changesParent)
  const isCovered = hasChild || isHearing
  if (wasCovered !== isCovered) setWasCovered(isCovered)
  const articleRef = useRef<HTMLElement>(null)
  useLastLook(articleRef, { hasChild, isHearing })
  const noteFocus = useFocus(articleRef, { isChild, isCovered })
  useRestAfterPress(articleRef, { isChild, isCovered })

  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- it only notes which button has focus
    <article
      ref={articleRef}
      className={isChild ? 'child' : undefined}
      aria-label={accessibilityLabel}
      hidden={isCovered}
      tabIndex={-1}
      onFocus={noteFocus}
    >
      {isChild && dismissable && (
        <CloseButton accessibilityLabel="Close" onPress={() => void onDismiss()} />
      )}
      {children}
    </article>
  )
}

interface Standing {
  /** Whether another Flow opened it */
  isChild: boolean
  /** Whether one that it opened has its place */
  isCovered: boolean
}

/** Whether an event is the end of a child that the Flow which opened it has something to do for */
const changesParent = (type: string) =>
  type.startsWith('done.') && type !== 'done.dismissed' && type !== 'done.kept'

/**
 * Leaves a child that has ended in sight, as it was last, until the Flow that opened it has heard what came of it
 *
 * The tracker asks the shop for the order first. Until then it would still say "Received", as if the yes had done nothing.
 */
function useLastLook(
  articleRef: RefObject<HTMLElement | null>,
  { hasChild, isHearing }: { hasChild: boolean; isHearing: boolean },
) {
  const childRef = useRef<Element>(null)
  useLayoutEffect(() => {
    if (hasChild) childRef.current = articleRef.current!.nextElementSibling
  }, [articleRef, hasChild])

  useLayoutEffect(() => {
    const child = childRef.current
    if (!isHearing || !child) return undefined
    // React has taken it off the page and is done with it. It can have been covered by one of its own
    child.removeAttribute('hidden')
    child.setAttribute('inert', '')
    articleRef.current!.after(child)
    return () => child.remove()
  }, [articleRef, isHearing])
}

/**
 * A child takes focus when it opens. The Flow that opened it gets it back, on the button that had it before
 *
 * Returns what notes that button.
 */
function useFocus(articleRef: RefObject<HTMLElement | null>, { isChild, isCovered }: Standing) {
  const openerRef = useRef<HTMLElement>(null)
  const wasCovered = useRef(isCovered)

  useLayoutEffect(() => {
    // Not when the user is in the conversation around this page
    if (isChild && document.hasFocus()) articleRef.current!.focus()
  }, [articleRef, isChild])

  useEffect(() => {
    const isBack = wasCovered.current && !isCovered
    wasCovered.current = isCovered
    // The Flow may have put focus on something itself, such as what came in the place of a button that is gone
    if (!isBack || !document.hasFocus() || document.activeElement !== document.body) return
    openerRef.current?.focus()
    // That button can be gone or disabled by now
    if (document.activeElement === document.body) articleRef.current!.focus()
  }, [articleRef, isCovered])

  // Noted as it comes, as what is hidden can have lost its focus by the time that its child is there. The strip that
  // stays in sight then has opened nothing
  return ({ target }: FocusEvent<HTMLElement>) => {
    if (!isCovered) openerRef.current = target
  }
}

let pressedAt = -Infinity
addEventListener(
  'pointerdown',
  () => {
    pressedAt = performance.now()
  },
  { capture: true },
)

/**
 * Keeps a Flow that takes the place of another out of the pointer's reach until it is there for a moment, and the
 * presses before that are over
 *
 * The second half of a double press on "Cancel Order" would land on the button that confirms it. A browser does not
 * count both halves as one double click where the system has a shorter time for it, nor always on a touch screen. And
 * a question that is slow to come can come just before somebody presses again.
 */
function useRestAfterPress(
  articleRef: RefObject<HTMLElement | null>,
  { isChild, isCovered }: Standing,
) {
  const wasCovered = useRef(false)
  useLayoutEffect(() => {
    const takesPlace = isChild || wasCovered.current
    wasCovered.current = isCovered
    if (isCovered) return undefined
    const { style } = articleRef.current!
    const shownAt = takesPlace ? performance.now() : -Infinity
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => {
      clearTimeout(timer)
      style.pointerEvents = ''
      removeEventListener('mousedown', keepFocus)
    }
    const rest = () => {
      // One more press in the meantime makes it longer
      const milliseconds = Math.max(pressedAt, shownAt) + gestureMilliseconds - performance.now()
      if (milliseconds <= 0) {
        stop()
        return
      }
      style.pointerEvents = 'none'
      addEventListener('mousedown', keepFocus)
      timer = setTimeout(rest, milliseconds)
    }
    rest()
    return stop
  }, [articleRef, isChild, isCovered])
}

/** A press beside everything takes focus from what has it, and a double one selects the nearest text */
const keepFocus = (event: MouseEvent) => event.preventDefault()
