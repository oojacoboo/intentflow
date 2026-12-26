import { createContext, type ReactNode, useContext, useId, useLayoutEffect, useState } from 'react'
import { Modal, type ModalProps } from 'react-native'

export type OverlayModalProps = Pick<ModalProps, 'animationType' | 'onRequestClose' | 'children'>

interface OpenModal {
  /** Draws another modal inside this one, or removes it */
  readonly draw: (id: string, modal: ReactNode) => void
  readonly setBelow: (below: OpenModal | undefined) => void
}

// Lowest first
const openModals: OpenModal[] = []

const EnclosingModalContext = createContext<OpenModal | undefined>(undefined)

/**
 * A Modal that opens above the ones that are open already
 *
 * On iOS a screen can show one Modal, and does not show a second one next to it. A Modal inside the
 * open one belongs to that one's screen, so each is drawn inside the one below it.
 */
export function StackedModal({ children, ...props }: OverlayModalProps) {
  const id = useId()
  const enclosing = useContext(EnclosingModalContext)
  const [above, setAbove] = useState<Readonly<Record<string, ReactNode>>>({})
  const [isPlaced, setIsPlaced] = useState(false)
  const [below, setBelow] = useState<OpenModal>()
  const [self] = useState<OpenModal>(() => ({
    draw: (key, modal) => setAbove((others) => ({ ...others, [key]: modal })),
    setBelow,
  }))

  // Nothing is drawn before this has run, so a modal takes its place ahead of any inside it
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- the stack is known only once it is mounted
    setBelow(openModals.at(-1))
    setIsPlaced(true)
    openModals.push(self)
    return () => {
      const position = openModals.indexOf(self)
      openModals.splice(position, 1)
      openModals[position]?.setBelow(openModals[position - 1])
    }
  }, [self])

  const modal = (
    <Modal
      key={id}
      {...props}
      transparent
      // iOS shows a Modal in portrait only, whatever the app allows, unless it is given the others
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape']}
    >
      <EnclosingModalContext value={self}>
        {children}
        {Object.values(above)}
      </EnclosingModalContext>
    </Modal>
  )
  const host = below === enclosing ? undefined : below

  useLayoutEffect(() => {
    host?.draw(id, modal)
  })
  useLayoutEffect(() => () => host?.draw(id, undefined), [host, id])

  return isPlaced && !host ? modal : null
}
