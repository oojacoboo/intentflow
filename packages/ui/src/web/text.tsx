'use client'

import {
  type ComponentProps,
  type CSSProperties,
  useContext,
  useId,
  useLayoutEffect,
  useRef,
} from 'react'
import { cssValue } from '../css-value.ts'
import type { TextProps } from '../types.ts'
import { textVariants } from '../variants.ts'
import { ariaAttributes } from './accessibility.ts'
import { BaseStyle } from './base-style.tsx'
import { OverlayHeadingContext } from './overlay-heading.ts'
import { toCss } from './style.ts'

export function Text(props: TextProps) {
  const { variant = 'body', numberOfLines, children } = props
  const attributes = {
    ...ariaAttributes(props),
    className: 'if-box if-text',
    style: { ...toCss(textVariants[variant], props), ...clampLines(numberOfLines) },
  }
  return (
    <>
      <BaseStyle />
      {variant === 'heading' ? (
        <Heading {...attributes}>{children}</Heading>
      ) : (
        <span {...attributes} aria-level={props.accessibilityRole === 'header' ? 2 : undefined}>
          {children}
        </span>
      )}
    </>
  )
}

function Heading({ children, ...attributes }: ComponentProps<'h2'>) {
  const id = useId()
  const registerHeading = useContext(OverlayHeadingContext)
  const headingRef = useRef<HTMLHeadingElement>(null)
  useLayoutEffect(
    () => (headingRef.current ? registerHeading?.(headingRef.current) : undefined),
    [registerHeading],
  )
  return (
    <h2 {...attributes} ref={headingRef} id={registerHeading && id}>
      {children}
    </h2>
  )
}

function clampLines(numberOfLines: number | undefined): CSSProperties | undefined {
  if (numberOfLines === undefined) return undefined
  return {
    display: '-webkit-box',
    overflow: 'hidden',
    WebkitBoxOrient: 'vertical',
    WebkitLineClamp: cssValue('numberOfLines', numberOfLines),
  }
}
