import type { GestureResponderEvent } from 'react-native'

/** The longest gap between the two halves of a double tap */
const gestureMilliseconds = 500
/** How far apart two taps of one finger land */
const nearby = 30

let last: { at: number; x: number; y: number; buttonId?: string } = { at: -Infinity, x: 0, y: 0 }

/**
 * Whether a press is the second half of a double tap
 *
 * It was meant for what was there before the first half. By now the same button can do something else, or
 * have another one in its place. A button that counts both halves of its own double tap, such as one more
 * and one more, passes its id.
 */
export function isSecondPress(
  { nativeEvent: { pageX: x, pageY: y } }: GestureResponderEvent,
  buttonId?: string,
): boolean {
  const at = Date.now()
  const isSecond = at - last.at < gestureMilliseconds && Math.hypot(x - last.x, y - last.y) < nearby
  const isOwn = buttonId !== undefined && buttonId === last.buttonId
  last = { at, x, y, buttonId }
  return isSecond && !isOwn
}
