import type { CloseButtonProps } from '@intentflow/ui'
import { isSecondPress } from './second-press.ts'

/** Puts away what covers something: an overlay of `FlowContainer`, or a card in the MCP view */
export function CloseButton({ accessibilityLabel, onPress }: CloseButtonProps) {
  return (
    <button
      type="button"
      className="close-button"
      aria-label={accessibilityLabel}
      onClick={(event) => {
        // So that the first Enter is noted, and a second one does not open again what gave this one focus back
        if (!isSecondPress(event)) onPress()
      }}
    />
  )
}
