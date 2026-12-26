import type { CSSProperties } from 'react'

export interface HandwritingProps {
  children: string | number
  /** In degrees */
  tilt?: number
}

/** What a hand wrote: names, numbers, the total. Its place sets the size with `--handwriting-size` */
export function Handwriting({ children, tilt = 0 }: HandwritingProps) {
  const style = { '--tilt': `${tilt}deg`, '--letters': String(children).length } as CSSProperties
  return (
    <span className="handwriting" style={style}>
      {children}
    </span>
  )
}

/** The tilt of what is written on one line of a list, so that lines below each other differ */
export const tiltOfLine = (position: number) => (position % 2 === 0 ? -5 : 4)
