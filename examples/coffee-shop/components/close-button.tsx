import type { CloseButtonProps } from '@intentflow/ui'

/** Puts away what covers something: an overlay of `FlowContainer`, or a card in the MCP view */
export function CloseButton({ accessibilityLabel, onPress }: CloseButtonProps) {
  return (
    <button
      type="button"
      className="close-button"
      aria-label={accessibilityLabel}
      onClick={onPress}
    />
  )
}
