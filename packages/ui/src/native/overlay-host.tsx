import {
  createContext,
  Fragment,
  type ReactNode,
  useContext,
  useId,
  useLayoutEffect,
  useState,
} from 'react'
import type { OverlayHostProps, SafeAreaInsets } from '../types.ts'
import { type OverlayModalProps, StackedModal } from './stacked-modal.tsx'

interface OverlayLayers {
  readonly show: (overlayId: string, modal: OverlayModalProps) => void
  readonly hide: (overlayId: string) => void
}

interface Layer {
  /** Missing once its overlay has closed below another one */
  readonly overlayId?: string
  readonly modal: OverlayModalProps
}

const OverlayLayersContext = createContext<OverlayLayers | undefined>(undefined)

export const InsetsContext = createContext<SafeAreaInsets | undefined>(undefined)

/**
 * Draws the overlays inside it, and keeps the content of each when others close
 *
 * Each layer's modal is inside the one below. When an overlay closes with others above it, its modal
 * stays, empty and see-through: removing it would mount the ones above again.
 */
export function OverlayHost({ insets, children }: OverlayHostProps): ReactNode {
  const [layers, setLayers] = useState<readonly Layer[]>([])
  const [handle] = useState<OverlayLayers>(() => ({
    show: (overlayId, modal) => setLayers((current) => withOverlay(current, { overlayId, modal })),
    hide: (overlayId) => setLayers((current) => withoutOverlay(current, overlayId)),
  }))
  return (
    <InsetsContext value={insets}>
      <OverlayLayersContext value={handle}>{children}</OverlayLayersContext>
      {layers.reduceRight<ReactNode>(
        (above, { overlayId, modal: { children: content, ...modal } }, position) => (
          // An overlay that replaces the top one takes over its modal, since iOS does not open a modal
          // while another is closing
          <StackedModal key={position} {...modal}>
            <Fragment key={overlayId}>{content}</Fragment>
            {above}
          </StackedModal>
        ),
        null,
      )}
    </InsetsContext>
  )
}

function withOverlay(layers: readonly Layer[], shown: Layer): readonly Layer[] {
  const isOpen = layers.some(({ overlayId }) => overlayId === shown.overlayId)
  return isOpen
    ? layers.map((layer) => (layer.overlayId === shown.overlayId ? shown : layer))
    : [...layers, shown]
}

function withoutOverlay(layers: readonly Layer[], overlayId: string): readonly Layer[] {
  const remaining = layers.map((layer) =>
    layer.overlayId === overlayId
      ? // Android opens a modal again, above the others, when its animation changes
        { modal: { ...layer.modal, onRequestClose: () => {}, children: undefined } }
      : layer,
  )
  while (remaining.length > 0 && remaining.at(-1)?.overlayId === undefined) remaining.pop()
  return remaining
}

/** A modal in the nearest OverlayHost, or where it is written when there is none */
export function OverlayModal(props: OverlayModalProps) {
  const layers = useContext(OverlayLayersContext)
  return layers ? <HostedModal {...props} layers={layers} /> : <StackedModal {...props} />
}

function HostedModal({ layers, ...modal }: OverlayModalProps & { layers: OverlayLayers }) {
  const overlayId = useId()
  useLayoutEffect(() => {
    layers.show(overlayId, modal)
  })
  useLayoutEffect(() => () => layers.hide(overlayId), [layers, overlayId])
  return null
}

/** Has the overlays that a Flow draws itself open where they are written, with the Flow's contexts */
export function OutsideOverlayHost({ children }: { children: ReactNode }) {
  return <OverlayLayersContext value={undefined}>{children}</OverlayLayersContext>
}
