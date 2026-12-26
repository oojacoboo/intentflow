interface Overlay {
  readonly dialog: HTMLDialogElement
  readonly recordFocus: (event: FocusEvent) => void
  /** Last element focused inside the dialog itself */
  focused?: HTMLElement
  /** Where focus was when the overlay was shown, then the same for each overlay below it */
  openers?: readonly HTMLElement[]
}

// Lowest first. The browser keeps one top layer for the whole document, and so does this
const overlays: Overlay[] = []

const positionOf = (dialog: HTMLDialogElement) =>
  overlays.findIndex((overlay) => overlay.dialog === dialog)

/** Shows an overlay above the others, but below any overlay inside it */
export function openOverlay(dialog: HTMLDialogElement) {
  const overlay: Overlay = {
    dialog,
    recordFocus({ target }) {
      if (target instanceof HTMLElement && target.closest('dialog') === dialog) {
        overlay.focused = target
      }
    },
  }
  dialog.addEventListener('focusin', overlay.recordFocus)
  const inside = overlays.findIndex((other) => dialog.contains(other.dialog))
  const position = inside === -1 ? overlays.length : inside
  overlays.splice(position, 0, overlay)

  // React runs the effects of an inner overlay first; the outer one then shows both, in order
  const outer = dialog.parentElement?.closest<HTMLDialogElement>('dialog.if-dialog')
  if (!outer || outer.open) showFrom(position)
}

/** Closes an overlay, and finds a place for focus when the element that had it is gone */
export function closeOverlay(dialog: HTMLDialogElement) {
  const [overlay] = overlays.splice(positionOf(dialog), 1)
  if (!overlay) return
  dialog.removeEventListener('focusin', overlay.recordFocus)
  dialog.close()

  const { activeElement } = document
  if (activeElement && activeElement !== document.body && !dialog.contains(activeElement)) return
  for (const opener of overlay.openers ?? []) {
    opener.focus({ preventScroll: true })
    if (document.activeElement === opener) return
  }
}

/** Shows an overlay the browser closed or dropped from its top layer; false when it is not in use */
export function restoreOverlay(dialog: HTMLDialogElement): boolean {
  const position = positionOf(dialog)
  if (position === -1) return false
  showFrom(position)
  return true
}

// Showing a dialog puts it on top, so the ones above it have to be shown again after it
function showFrom(position: number) {
  for (const [index, overlay] of overlays.entries()) {
    if (index < position) continue
    const { dialog, focused } = overlay
    overlay.openers ??= openersAbove(overlays[index - 1])
    dialog.close()
    showModal(dialog)
    focused?.focus({ preventScroll: true })
  }
}

function openersAbove(below: Overlay | undefined): HTMLElement[] {
  const { activeElement } = document
  const openers = [...(below?.openers ?? [])]
  if (activeElement instanceof HTMLElement && activeElement !== document.body) {
    openers.unshift(activeElement)
  }
  return openers
}

// The browser focuses the first control that is not inert, which should be one of the Flow's own
function showModal(dialog: HTMLDialogElement) {
  const closeButton = dialog.querySelector<HTMLElement>('.if-dialog-close')
  if (closeButton) closeButton.inert = true
  dialog.showModal()
  if (closeButton) closeButton.inert = false
}
