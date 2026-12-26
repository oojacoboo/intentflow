import { cssValue } from './css-value.ts'
import type { Scale } from './theme.ts'
import type { StyleProps, TextStyleProps } from './types.ts'

type StyleInput = StyleProps & TextStyleProps
type StyleName = keyof StyleInput

// The whitelist of style props, each with the scale its tokens come from. Shorthands come before the
// sides they cover, so the more specific prop wins whatever order the props were written in.
const styleScales: Readonly<Record<StyleName, Scale | undefined>> = {
  padding: 'spacing',
  paddingHorizontal: 'spacing',
  paddingVertical: 'spacing',
  paddingTop: 'spacing',
  paddingRight: 'spacing',
  paddingBottom: 'spacing',
  paddingLeft: 'spacing',
  margin: 'spacing',
  marginHorizontal: 'spacing',
  marginVertical: 'spacing',
  marginTop: 'spacing',
  marginRight: 'spacing',
  marginBottom: 'spacing',
  marginLeft: 'spacing',
  gap: 'spacing',
  flex: undefined,
  flexWrap: undefined,
  alignItems: undefined,
  alignSelf: undefined,
  justifyContent: undefined,
  width: 'spacing',
  height: 'spacing',
  minHeight: 'spacing',
  maxWidth: 'spacing',
  backgroundColor: 'colors',
  borderColor: 'colors',
  borderWidth: undefined,
  borderRadius: 'radii',
  color: 'colors',
  fontSize: 'fontSizes',
  fontWeight: undefined,
  fontFamily: 'fonts',
  textAlign: undefined,
}

const styleNames = Object.keys(styleScales) as StyleName[]

const shorthandSides: Readonly<Partial<Record<StyleName, readonly StyleName[]>>> = {
  padding: ['paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft'],
  paddingHorizontal: ['paddingRight', 'paddingLeft'],
  paddingVertical: ['paddingTop', 'paddingBottom'],
  margin: ['marginTop', 'marginRight', 'marginBottom', 'marginLeft'],
  marginHorizontal: ['marginRight', 'marginLeft'],
  marginVertical: ['marginTop', 'marginBottom'],
}

export type ResolvedStyle = Partial<Record<StyleName, string | number>>

/**
 * Merges the style props of each layer, later layers winning, and resolves their tokens
 *
 * Any other prop on a layer is ignored, so a component can pass its props whole. Throws on a value
 * that is more than one CSS value.
 */
export function resolveStyle(
  layers: readonly StyleInput[],
  resolveToken: (scale: Scale, name: string) => string | number,
): ResolvedStyle {
  const style: ResolvedStyle = {}
  for (const layer of layers) {
    for (const name of styleNames) {
      const value = layer[name]
      if (value === undefined) continue
      const scale = styleScales[name]
      const token = scale && typeof value === 'string' ? /^\$([\w-]+)$/.exec(value)?.[1] : undefined
      const resolved =
        scale && token !== undefined ? resolveToken(scale, token) : cssValue(name, value)
      for (const property of shorthandSides[name] ?? [name]) style[property] = resolved
    }
  }
  return style
}
