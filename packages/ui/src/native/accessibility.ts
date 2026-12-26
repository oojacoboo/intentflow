import { isValidElement, type ReactNode, useEffect } from 'react'
import { AccessibilityInfo, Platform } from 'react-native'
import type { AccessibilityProps } from '../types.ts'

/** Accessibility props for the element, which is announced when it appears as an alert */
export function useNativeAccessibility({
  accessibilityLabel,
  accessibilityRole,
  accessibilityHint,
  testID,
  children,
}: AccessibilityProps & { children?: ReactNode }) {
  const isAlert = accessibilityRole === 'alert'
  useAnnouncement(isAlert ? (accessibilityLabel ?? readableText(children)) : undefined)
  return {
    accessibilityLabel,
    accessibilityRole,
    accessibilityHint,
    // Browsers announce an alert by its role; Android needs to be told
    accessibilityLiveRegion: isAlert ? ('assertive' as const) : undefined,
    testID,
  }
}

/** Has VoiceOver read a text when it appears or changes, since iOS has no live regions */
export function useAnnouncement(text: string | undefined) {
  useEffect(() => {
    if (Platform.OS !== 'ios' || !text) return
    // VoiceOver drops an announcement made while it reads something else, unless it is queued
    AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true })
  }, [text])
}

/** The text in children as they were passed; what a component inside them renders is out of reach */
function readableText(children: ReactNode): string {
  return collectText(children).replaceAll(/\s+/g, ' ').trim()
}

function collectText(children: ReactNode): string {
  if (Array.isArray(children)) return children.map(collectText).join('')
  if (isValidElement<{ accessibilityLabel?: string; children?: ReactNode }>(children)) {
    const { accessibilityLabel, children: inner } = children.props
    return ` ${accessibilityLabel ?? collectText(inner)} `
  }
  return typeof children === 'string' || typeof children === 'number' ? String(children) : ''
}
