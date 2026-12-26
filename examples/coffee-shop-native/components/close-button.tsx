import type { CloseButtonProps } from '@intentflow/ui'
import { Pressable } from 'react-native'
import Svg, { Path } from 'react-native-svg'
import { colors, corner } from './design.ts'
import { useLayout } from './layout.ts'

const size = 44

export interface OverlayCloseButtonProps extends CloseButtonProps {
  /** The overlay it is on */
  place: 'modal' | 'sheet' | 'fullscreen'
}

/** Puts away an overlay. It is on the line of the title, over what scrolls under it */
export function CloseButton({ place, accessibilityLabel, onPress }: OverlayCloseButtonProps) {
  const { isNarrow } = useLayout(place)
  const marginTop = place === 'sheet' ? 12 : 22
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      onPress={onPress}
      style={({ pressed }) => ({
        width: size,
        height: size,
        alignItems: 'center',
        justifyContent: 'center',
        marginTop,
        marginRight: isNarrow ? 4 : 12,
        // Takes no height from the title below it
        marginBottom: -(marginTop + size),
        zIndex: 1,
        borderRadius: corner,
        // Its own blue, for when white paper scrolls under it
        backgroundColor: pressed ? colors.printBluePressed : colors.printBlue,
      })}
    >
      <Svg width={18} height={18} viewBox="0 0 18 18">
        <Path d="M2.3 2.3L15.7 15.7M15.7 2.3L2.3 15.7" stroke={colors.cupWhite} strokeWidth={2.7} />
      </Svg>
    </Pressable>
  )
}
