import { useEffect, useState } from 'react'
import { AccessibilityInfo, Animated } from 'react-native'

/** Whether the system asks for less motion; true until it has said so */
export function useReducedMotion(): boolean {
  const [isReduced, setIsReduced] = useState(true)
  useEffect(() => {
    let isMounted = true
    void AccessibilityInfo.isReduceMotionEnabled().then((isEnabled) => {
      if (isMounted) setIsReduced(isEnabled)
    })
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setIsReduced)
    return () => {
      isMounted = false
      subscription.remove()
    }
  }, [])
  return isReduced
}

/** Goes from 0 to 1 again and again while it is on screen; nothing when there should be no motion */
export function useLoop(milliseconds: number): Animated.Value | undefined {
  const isReduced = useReducedMotion()
  const [progress] = useState(() => new Animated.Value(0))
  useEffect(() => {
    if (isReduced) return undefined
    const loop = Animated.loop(
      Animated.timing(progress, {
        toValue: 1,
        duration: milliseconds,
        easing: (time) => time,
        // The native driver has no properties of a drawing
        useNativeDriver: false,
        isInteraction: false,
      }),
    )
    loop.start()
    return () => loop.stop()
  }, [isReduced, milliseconds, progress])
  return isReduced ? undefined : progress
}

/** Whether something has gone on for long enough to show it. What is over at once shows nothing */
export function useLasting(isGoingOn: boolean, milliseconds = 250): boolean {
  const [isLasting, setIsLasting] = useState(false)
  useEffect(() => {
    if (!isGoingOn) return undefined
    const timer = setTimeout(() => setIsLasting(true), milliseconds)
    return () => {
      clearTimeout(timer)
      setIsLasting(false)
    }
  }, [isGoingOn, milliseconds])
  return isGoingOn && isLasting
}
