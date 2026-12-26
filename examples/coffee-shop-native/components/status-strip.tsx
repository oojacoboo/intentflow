import { Fragment } from 'react'
import { View } from 'react-native'
import { colors, corner, printedLine } from './design.ts'
import { useLayout } from './layout.ts'
import { CheckMark } from './marks.tsx'
import { Print } from './print.tsx'

export interface StatusStep {
  name: string
  /** `now` is under way, `later` has not begun */
  progress: 'done' | 'now' | 'later'
  /** Where the order is; a step can be the current one and done, as when it is ready */
  isCurrent?: boolean
}

const progressNames = { done: ', done', now: ', now', later: '' }

/** How far an order is: a check mark is done, half a check mark is under way */
export function StatusStrip({ steps }: { steps: readonly StatusStep[] }) {
  const { scale, innerWidth, isTight, isStacked } = useLayout()
  // Four names beside each other are what needs the room first
  const isSmall = isTight || innerWidth / scale <= 336
  return (
    <View
      accessibilityRole="list"
      style={{
        flexDirection: isStacked ? 'column' : 'row',
        backgroundColor: colors.cupWhite,
        borderRadius: corner,
      }}
    >
      {steps.map(({ name, progress, isCurrent = false }, position) => (
        <Fragment key={name}>
          {position > 0 && (
            <View
              style={{
                [isStacked ? 'height' : 'width']: printedLine,
                backgroundColor: colors.printBlue,
              }}
            />
          )}
          <View
            accessible
            accessibilityLabel={`${name}${progressNames[progress]}`}
            accessibilityState={{ selected: isCurrent }}
            style={
              isStacked
                ? {
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    paddingVertical: 8,
                    paddingHorizontal: 12,
                  }
                : {
                    flex: 1,
                    alignItems: 'center',
                    justifyContent: 'flex-end',
                    gap: 8,
                    // As high with a mark as without
                    minHeight: (isSmall ? 68 : 82) + 20 * scale,
                    paddingTop: 12,
                    paddingBottom: 10,
                  }
            }
          >
            <View style={isStacked && { width: 40, minHeight: 30 }}>
              {progress !== 'later' && (
                <View style={{ width: isStacked ? 40 : isSmall ? 56 : 68 }}>
                  <CheckMark variant={position} isHalf={progress === 'now'} />
                </View>
              )}
            </View>
            <Print
              size={isSmall && !isStacked ? 12 : 14}
              weight={progress === 'later' ? 600 : 800}
              leading={1.4}
              tracking={isSmall ? -0.02 : -0.01}
              color={progress === 'later' ? colors.printBlueFaded : colors.printBlue}
              style={{ flexShrink: 1, textAlign: isStacked ? 'left' : 'center' }}
            >
              {name}
            </Print>
          </View>
        </Fragment>
      ))}
    </View>
  )
}
