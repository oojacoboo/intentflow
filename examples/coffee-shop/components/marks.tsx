import type { ReactNode } from 'react'

const rings = [
  'M76 3C50 0 14 3 6 17C-1 32 22 42 50 41.5C80 41 98 33 95 20C92 9 66 4 38 9',
  'M36 42C8 38 0 26 7 15C15 3 45 2 66 4C90 6 99 16 95 26C90 39 55 44 20 36',
  'M88 11C62 -1 20 1 7 14C-3 27 15 40 46 42C78 43 97 34 96 21C95 8 76 1 52 4',
]

const checkMarks = [
  'M12 27C16 32 20 38 23 45C30 28 42 14 56 4',
  'M11 30C16 33 20 39 24 47C30 30 40 17 54 8',
  'M13 25C16 32 20 40 26 44C31 27 44 13 57 8',
]

const boxCheckMarks = [
  'M11 23C13 26 15.5 30 17 34C21 24 28 12 37 4',
  'M10 26C12 27 14.5 31 16 35C19 25 26 14 35 7',
  'M12 22C13 26 15 31 18 33C21 22 29 11 38 7',
]
const boxCross = 'M10 14C14 19 20 28 25 36M26 13C21 20 14 29 8 37'

/** The hand never draws a mark the same way twice; any number picks one of the ways */
const variantOf = (paths: readonly string[], variant: number) => paths[variant % paths.length]

/** The shop's logo: two printed cups for the eyes, and a smile drawn by hand */
export function ShopMark() {
  return (
    <svg className="shop-mark" viewBox="0 0 48 48" aria-hidden="true">
      <path
        className="shop-mark-cups"
        d="M6.4 3.4H20.6V7H6.4ZM8 8.8H19L17.6 22.6H9.4ZM27.4 3.4H41.6V7H27.4ZM29 8.8H40L38.6 22.6H30.4Z"
      />
      <path
        className="shop-mark-smile"
        d="M8 31C11.6 39.4 17 43.2 24.2 43.2C31.4 43.2 36.8 39.2 40.2 30.6M4.4 32.4C6.6 32 8.8 30.8 10.4 28.8M37.6 28.4C39.2 30.4 41.4 31.6 43.6 32"
      />
    </svg>
  )
}

interface MarkProps {
  className: string
  viewBox: string
  /** Fills the box of its class, whatever the proportions */
  isStretched?: boolean
  strokeWidth: number
  children: ReactNode
}

function Mark({ className, viewBox, isStretched = false, strokeWidth, children }: MarkProps) {
  return (
    <svg
      className={`mark ${isStretched ? 'mark-stretched ' : ''}${className}`}
      viewBox={viewBox}
      preserveAspectRatio={isStretched ? 'none' : undefined}
      strokeWidth={strokeWidth}
      aria-hidden="true"
    >
      {children}
    </svg>
  )
}

/** Around the word that was chosen, in a positioned parent */
export function Ring({ variant = 0 }: { variant?: number }) {
  return (
    <Mark className="ring" viewBox="0 0 100 44" isStretched strokeWidth={3.5}>
      <path d={variantOf(rings, variant)} />
    </Mark>
  )
}

/** Done */
export function CheckMark({ variant = 0 }: { variant?: number }) {
  return (
    <Mark className="check-mark" viewBox="0 0 68 52" strokeWidth={5}>
      <path d={variantOf(checkMarks, variant)} />
    </Mark>
  )
}

/** In progress: the hand is still at it */
export function HalfCheckMark() {
  return (
    <Mark className="check-mark half-check-mark" viewBox="0 0 68 52" strokeWidth={5}>
      <path d="M11 30C16 33 20 39 24 47" />
      <path className="mark-drawing" d="M24 47C30 30 40 17 54 8" />
    </Mark>
  )
}

/** Under a total */
export function DoubleUnderline() {
  return (
    <Mark className="double-underline" viewBox="0 0 140 14" isStretched strokeWidth={3.5}>
      <path d="M2 4C45 1 95 1 139 3M12 11C50 8 95 7 131 9" />
    </Mark>
  )
}

/** Through what is cancelled, in a positioned parent */
export function Strike() {
  return (
    <Mark className="strike" viewBox="0 0 320 24" isStretched strokeWidth={5}>
      <path d="M2 20C70 12 190 17 318 3" />
    </Mark>
  )
}

/** Beside a problem */
export function Cross() {
  return (
    <Mark className="mark-red cross" viewBox="0 0 36 40" strokeWidth={4}>
      <path d="M6 6C14 14 22 24 30 33M31 5C23 13 13 24 5 34" />
    </Mark>
  )
}

/** Around a problem in red, and around what the customer said in black, in a positioned parent */
export function HandDrawnFrame({ pen }: { pen: 'black' | 'red' }) {
  return (
    <Mark
      className={`${pen === 'red' ? 'mark-red ' : ''}hand-drawn-frame`}
      viewBox="0 0 200 52"
      isStretched
      strokeWidth={3}
    >
      <path d="M6 4C60 2 140 3 195 5C197 18 196 34 194 48C140 50 60 49 5 47C3 34 4 16 8 1" />
    </Mark>
  )
}

export interface PrintedBoxProps {
  /** What the hand has put in it */
  mark?: 'check' | 'cross'
  /** Whether the hand is drawing the mark at the moment */
  isDrawing?: boolean
  variant?: number
}

/** The printed box in front of what can be chosen */
export function PrintedBox({ mark, isDrawing = false, variant = 0 }: PrintedBoxProps) {
  return (
    <svg className="printed-box" viewBox="0 0 40 44" width={40} height={44} aria-hidden="true">
      <rect x={6} y={10} width={22} height={30} rx={3} />
      {mark && (
        <path
          className={isDrawing ? 'mark-drawing' : undefined}
          d={mark === 'cross' ? boxCross : variantOf(boxCheckMarks, variant)}
        />
      )}
    </svg>
  )
}

/** The box on a solid blue button, which turns white under the hand that checks it */
export function ButtonBox({ isDrawing = false }: { isDrawing?: boolean }) {
  return (
    <svg className="printed-box" viewBox="0 0 36 44" width={23} height={28} aria-hidden="true">
      <rect x={4} y={4} width={28} height={36} rx={3} />
      {isDrawing && (
        <path className="mark-drawing" d="M9 23C11.5 26 13.5 29.5 15 33C17.5 24 22 16 27.5 11" />
      )}
    </svg>
  )
}

/** Printed beside what opens and closes below it */
export function PlusMinus({ isMinus }: { isMinus: boolean }) {
  return (
    <svg className="plus-minus" viewBox="0 0 16 16" width={16} height={16} aria-hidden="true">
      <path d={isMinus ? 'M2 8H14' : 'M8 2V14M2 8H14'} />
    </svg>
  )
}
