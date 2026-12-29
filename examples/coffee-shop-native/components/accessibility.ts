import { useEffect, useRef } from 'react'
import { AccessibilityInfo, type HostInstance } from 'react-native'

/** Has the screen reader say something that nobody moved to, after what it is saying */
export function announce(text: string): void {
  AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true })
}

/** Moves the screen reader, as when what it was on is gone */
export function moveScreenReaderTo(view: HostInstance | null): void {
  if (view) AccessibilityInfo.sendAccessibilityEvent(view, 'focus')
}

export interface AnnouncementOptions {
  /** Also when it is there from the start, as a problem is when it appears */
  fromStart?: boolean
  /** What the text is about. The same words about another one are read out again */
  about?: string | number | undefined
  /** While something else says the same. It is not made up for later */
  isSilent?: boolean
}

/** Reads a text out when it or what it is about changes. iOS has no live regions, so both systems are told the same way */
export function useAnnouncement(
  text: string | undefined,
  { fromStart = false, about, isSilent = false }: AnnouncementOptions = {},
): void {
  const said = useRef<{ text?: string | undefined; about?: string | number | undefined }>(
    fromStart ? {} : { text, about },
  )
  useEffect(() => {
    if (text === said.current.text && about === said.current.about) return
    said.current = { text, about }
    if (text && !isSilent) announce(text)
  }, [text, about, isSilent])
}
