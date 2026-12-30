import type { ReactNode } from 'react'
import { Animated, StyleSheet, View, type ViewStyle } from 'react-native'
import Svg, { Path, Rect, type PathProps } from 'react-native-svg'
import { colors } from './design.ts'
import {
  boxCheckMarks,
  boxCross,
  buttonBoxCheckMark,
  checkMarks,
  cross,
  doubleUnderline,
  halfCheckMark,
  handDrawnFrame,
  otherHalfCheckMark,
  rings,
  shopMarkCups,
  shopMarkSmile,
  strike,
} from './mark-paths.ts'
import { useLoop } from './motion.ts'

/** The hand never draws a mark the same way twice; any number picks one of the ways */
const variantOf = (paths: readonly string[], variant: number) => paths[variant % paths.length]

/** A line of the pen, with round ends */
const Stroke = (props: PathProps) => (
  <Path fill="none" strokeLinecap="round" strokeLinejoin="round" {...props} />
)

const AnimatedPath = Animated.createAnimatedComponent(Path)

/** Longer than each stroke that is drawn again and again */
const strokeLength = 62

interface DrawnStrokeProps {
  d: string | undefined
  stroke: string
  strokeWidth: number
  /** What is left of the stroke without motion */
  still?: 'drawn' | 'away'
  milliseconds?: number
}

/** A stroke that the hand is drawing at the moment */
function DrawnStroke({ still = 'drawn', milliseconds = 1600, ...stroke }: DrawnStrokeProps) {
  const progress = useLoop(milliseconds)
  if (!progress) return still === 'drawn' ? <Stroke {...stroke} /> : null
  return (
    <AnimatedPath
      {...stroke}
      fill="none"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeDasharray={[strokeLength, strokeLength]}
      strokeDashoffset={progress.interpolate({
        inputRange: [0, 0.5, 1],
        outputRange: [strokeLength, 0, 0],
      })}
      strokeOpacity={progress.interpolate({ inputRange: [0, 0.85, 1], outputRange: [1, 1, 0] })}
    />
  )
}

/** Marks say nothing that the text beside them does not say */
function Drawing({ style, children }: { style?: ViewStyle; children: ReactNode }) {
  return (
    <View
      style={[{ pointerEvents: 'none' }, style]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {children}
    </View>
  )
}

interface StretchedMarkProps {
  d: string | undefined
  /** Of the drawing the path was made in */
  width: number
  height: number
  stroke?: string
  strokeWidth: number
  style?: ViewStyle
}

/** Fills its box whatever the proportions, with the pen as thick as ever */
function StretchedMark({
  d,
  width,
  height,
  stroke = colors.markerBlack,
  strokeWidth,
  style,
}: StretchedMarkProps) {
  // A drawing ends at its edge, so it is larger than the box by what the pen goes over it
  const [x, y] = [width * 0.05, height * 0.2]
  return (
    <Drawing style={style}>
      <Svg
        style={{ position: 'absolute', left: '-5%', top: '-20%' }}
        width="110%"
        height="140%"
        viewBox={`${-x} ${-y} ${width + 2 * x} ${height + 2 * y}`}
        preserveAspectRatio="none"
      >
        <Stroke d={d} stroke={stroke} strokeWidth={strokeWidth} vectorEffect="non-scaling-stroke" />
      </Svg>
    </Drawing>
  )
}

/** The shop's logo: two printed cups for the eyes, and a smile drawn by hand */
export function ShopMark({ size = 40, style }: { size?: number; style?: ViewStyle }) {
  return (
    <Drawing style={style}>
      <Svg width={size} height={size} viewBox="0 0 48 48">
        <Path d={shopMarkCups} fill={colors.cupWhite} />
        <Stroke d={shopMarkSmile} stroke={colors.cupWhite} strokeWidth={3.8} />
      </Svg>
    </Drawing>
  )
}

/** Around the word that was chosen */
export function Ring({ variant = 0, style }: { variant?: number; style: ViewStyle }) {
  return (
    <StretchedMark
      d={variantOf(rings, variant)}
      width={100}
      height={44}
      strokeWidth={3.5}
      style={{ position: 'absolute', ...style }}
    />
  )
}

/** Around a problem in red, and around what the customer said in black */
export function HandDrawnFrame({ pen }: { pen: 'black' | 'red' }) {
  return (
    <StretchedMark
      d={handDrawnFrame}
      width={200}
      height={52}
      stroke={pen === 'red' ? colors.redPen : colors.markerBlack}
      strokeWidth={3}
      style={StyleSheet.absoluteFill as ViewStyle}
    />
  )
}

/** Under a total */
export function DoubleUnderline() {
  return (
    <StretchedMark
      d={doubleUnderline}
      width={140}
      height={14}
      strokeWidth={3.5}
      style={{ height: 14 }}
    />
  )
}

/** Through what is cancelled */
export function Strike() {
  return (
    <Drawing style={{ position: 'absolute', inset: 0, justifyContent: 'center' }}>
      <StretchedMark
        d={strike}
        width={320}
        height={24}
        strokeWidth={5}
        style={{ height: 24, marginHorizontal: 8 }}
      />
    </Drawing>
  )
}

interface CheckMarkProps {
  variant?: number
  /** In progress: the hand is still at it */
  isHalf?: boolean
  size?: number
}

/** Done */
export function CheckMark({ variant = 0, isHalf = false, size = 68 }: CheckMarkProps) {
  const pen = { stroke: colors.markerBlack, strokeWidth: 5 }
  return (
    <Drawing style={{ width: '100%', maxWidth: size, aspectRatio: 68 / 52 }}>
      <Svg width="100%" height="100%" viewBox="0 0 68 52">
        {isHalf ? (
          <>
            <Stroke d={halfCheckMark} {...pen} />
            <DrawnStroke d={otherHalfCheckMark} still="away" milliseconds={2400} {...pen} />
          </>
        ) : (
          <Stroke d={variantOf(checkMarks, variant)} {...pen} />
        )}
      </Svg>
    </Drawing>
  )
}

/** Beside a problem */
export function Cross() {
  return (
    <Drawing>
      <Svg width={32} height={36} viewBox="0 0 36 40">
        <Stroke d={cross} stroke={colors.redPen} strokeWidth={4} />
      </Svg>
    </Drawing>
  )
}

export interface PrintedBoxProps {
  /** What the hand has put in it */
  mark?: 'check' | 'cross'
  /** Whether the hand is drawing the mark at the moment */
  isDrawing?: boolean
  variant?: number
  width?: number
  height?: number
  /** Of the box and the mark, on something red */
  ink?: string
  isDashed?: boolean
}

/** The printed box in front of what can be chosen */
export function PrintedBox({
  mark,
  isDrawing = false,
  variant = 0,
  width = 40,
  height = 44,
  ink,
  isDashed = false,
}: PrintedBoxProps) {
  const d = mark === 'cross' ? boxCross : variantOf(boxCheckMarks, variant)
  const pen = { stroke: ink ?? colors.markerBlack, strokeWidth: 3.5 }
  return (
    <Drawing>
      <Svg width={width} height={height} viewBox="0 0 40 44">
        <Rect
          x={6}
          y={10}
          width={22}
          height={30}
          rx={3}
          fill={ink ? 'none' : colors.cupWhite}
          stroke={ink ?? colors.printBlue}
          strokeWidth={2}
          strokeDasharray={isDashed ? [4, 4] : undefined}
        />
        {mark && (isDrawing ? <DrawnStroke d={d} {...pen} /> : <Stroke d={d} {...pen} />)}
      </Svg>
    </Drawing>
  )
}

/** The box on a solid blue button, which turns white under the hand that checks it */
export function ButtonBox({ isDrawing, ink }: { isDrawing: boolean; ink: string }) {
  return (
    <Drawing>
      <Svg width={23} height={28} viewBox="0 0 36 44">
        <Rect
          x={4}
          y={4}
          width={28}
          height={36}
          rx={3}
          fill={isDrawing ? colors.cupWhite : 'none'}
          stroke={isDrawing ? colors.cupWhite : ink}
          strokeWidth={2.5}
        />
        {isDrawing && (
          <DrawnStroke d={buttonBoxCheckMark} stroke={colors.markerBlack} strokeWidth={4} />
        )}
      </Svg>
    </Drawing>
  )
}

/** Printed signs of 16 by 16, with straight lines */
export function Sign({ sign, color }: { sign: 'plus' | 'minus'; color: string }) {
  return (
    <Drawing>
      <Svg width={16} height={16} viewBox="0 0 16 16">
        <Path d={sign === 'plus' ? 'M8 2V14M2 8H14' : 'M2 8H14'} stroke={color} strokeWidth={2.6} />
      </Svg>
    </Drawing>
  )
}
