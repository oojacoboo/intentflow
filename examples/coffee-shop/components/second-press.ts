/** The longest gap between the two halves of a double press on common systems */
export const gestureMilliseconds = 500

let keyPressedAt = -Infinity

/**
 * Whether a press is the second half of a double click, or of a double press of a key
 *
 * It was meant for what was there before the first half. By now the same button can do something else, or
 * have another line of a list in it.
 */
export function isSecondPress({ detail, timeStamp }: { detail: number; timeStamp: number }) {
  // A browser counts the clicks of a pointer in `detail`, which is 0 for a key
  if (detail > 0) return detail > 1
  const isSecond = timeStamp - keyPressedAt < gestureMilliseconds
  keyPressedAt = timeStamp
  return isSecond
}

let lastPressed: EventTarget | undefined

/**
 * Whether a click is the second half of a double click that began on something else, which is gone by now
 *
 * For a button that counts both halves of its own double click, such as one more and one more.
 */
export function isStrayPress({
  detail,
  currentTarget,
}: {
  detail: number
  currentTarget: EventTarget
}) {
  const isStray = detail > 1 && lastPressed !== currentTarget
  if (!isStray) lastPressed = currentTarget
  return isStray
}
