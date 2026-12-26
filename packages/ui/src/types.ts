import type { ComponentType, ReactNode } from 'react'
import type { Theme, Token } from './theme.ts'

/**
 * A color token, or a color in a form that React Native has too
 *
 * Listing the forms, rather than taking any string, is what makes a mistyped token an error. The type
 * cannot check what is between the parentheses; React Native takes plain numbers there and no
 * percentage or angle that CSS allows beside them, and the native entry throws on the rest.
 */
export type Color =
  | Token<'colors'>
  | `#${string}`
  | `${'rgb' | 'rgba' | 'hsl' | 'hsla'}(${string})`
  | 'transparent'
  | 'white'
  | 'black'

/** A share of the space around the element; pixels are plain numbers */
export type Length = `${number}%`

export type Space = Token<'spacing'> | number | Length

export interface StyleProps {
  padding?: Space
  paddingHorizontal?: Space
  paddingVertical?: Space
  paddingTop?: Space
  paddingRight?: Space
  paddingBottom?: Space
  paddingLeft?: Space
  margin?: Space | 'auto'
  marginHorizontal?: Space | 'auto'
  marginVertical?: Space | 'auto'
  marginTop?: Space | 'auto'
  marginRight?: Space | 'auto'
  marginBottom?: Space | 'auto'
  marginLeft?: Space | 'auto'
  gap?: Space
  flex?: number
  flexWrap?: 'nowrap' | 'wrap'
  alignItems?: 'flex-start' | 'center' | 'flex-end' | 'stretch' | 'baseline'
  alignSelf?: 'auto' | 'flex-start' | 'center' | 'flex-end' | 'stretch' | 'baseline'
  justifyContent?:
    | 'flex-start'
    | 'center'
    | 'flex-end'
    | 'space-between'
    | 'space-around'
    | 'space-evenly'
  width?: Space | 'auto'
  height?: Space | 'auto'
  minHeight?: Space
  maxWidth?: Space
  backgroundColor?: Color
  borderColor?: Color
  borderWidth?: number
  borderRadius?: Token<'radii'> | number | Length
}

export interface TextStyleProps {
  color?: Color
  fontSize?: Token<'fontSizes'> | number
  fontWeight?: 'normal' | 'bold' | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900
  fontFamily?: Token<'fonts'>
  textAlign?: 'left' | 'center' | 'right'
}

export type AccessibilityRole =
  | 'alert'
  | 'button'
  | 'header'
  | 'image'
  | 'link'
  | 'list'
  | 'none'
  | 'progressbar'
  | 'search'
  | 'timer'
  | 'toolbar'

export interface AccessibilityProps {
  accessibilityLabel?: string
  accessibilityRole?: AccessibilityRole
  accessibilityHint?: string
  testID?: string
}

export interface StackProps extends StyleProps, AccessibilityProps {
  direction?: 'row' | 'column'
  children?: ReactNode
}

export type TextVariant = 'body' | 'heading' | 'label' | 'caption' | 'bold'

export interface TextProps extends StyleProps, TextStyleProps, AccessibilityProps {
  variant?: TextVariant
  /** Truncates after this many lines */
  numberOfLines?: number
  children?: ReactNode
}

export type ButtonVariant = 'primary' | 'secondary' | 'destructive' | 'ghost'

export interface ButtonProps extends StyleProps, AccessibilityProps {
  variant?: ButtonVariant
  onPress?: () => void
  disabled?: boolean
  /** Shows progress and blocks presses, but keeps focus, which `disabled` does not */
  loading?: boolean
  /** Whether this choice, or this toggle, is on; leave it out for an action */
  selected?: boolean
  children?: ReactNode
}

export type CardVariant = 'default' | 'subtle' | 'highlight' | 'success' | 'error'

export interface CardProps extends StyleProps, AccessibilityProps {
  variant?: CardVariant
  children?: ReactNode
}

/** Style props lay out the whole field; accessibility props apply to the control inside it */
export interface InputProps extends StyleProps, AccessibilityProps {
  label: string
  value?: string
  defaultValue?: string
  onChangeText?: (text: string) => void
  placeholder?: string
  disabled?: boolean
  error?: string
  secureTextEntry?: boolean
  keyboardType?: 'default' | 'email-address' | 'numeric' | 'decimal-pad' | 'phone-pad' | 'url'
  multiline?: boolean
}

export interface SeparatorProps extends StyleProps, AccessibilityProps {}

export interface SpinnerProps extends AccessibilityProps {
  size?: 'small' | 'large'
  color?: Color
}

interface ListBaseProps<Entry> extends StyleProps, AccessibilityProps {
  /** Identifies an entry across renders; its index is used without one */
  keyExtractor?: (entry: Entry, index: number) => string
  /** Numbers the entries */
  ordered?: boolean
}

/** Entries React can render as they are need no `renderItem` */
export type ListProps<Entry> = ListBaseProps<Entry> &
  (
    | { items: readonly Entry[]; renderItem: (entry: Entry, index: number) => ReactNode }
    | {
        items: readonly (Entry & ReactNode)[]
        renderItem?: (entry: Entry, index: number) => ReactNode
      }
  )

type RenderableKey<Row> = {
  [Key in keyof Row]-?: Row[Key] extends ReactNode ? Key : never
}[keyof Row] &
  string

interface TableColumnBase {
  header: string
  align?: 'left' | 'center' | 'right'
  /** Marks the column that names its row */
  rowHeader?: boolean
}

/** A column shows `row[key]` when React can render it, and otherwise needs `render` */
export type TableColumn<Row> = TableColumnBase &
  (
    | { key: RenderableKey<Row>; render?: (row: Row, index: number) => ReactNode }
    | { key: string; render: (row: Row, index: number) => ReactNode }
  )

export interface TableProps<Row> extends StyleProps, AccessibilityProps {
  columns: readonly TableColumn<Row>[]
  rows: readonly Row[]
  /** Identifies a row across renders; its index is used without one */
  keyExtractor?: (row: Row, index: number) => string
  caption?: string
}

export interface LinkProps extends StyleProps, TextStyleProps, AccessibilityProps {
  href: string
  target?: '_self' | '_blank'
  children?: ReactNode
}

export type DisplayMode = 'inline' | 'modal' | 'fullscreen' | 'sheet'

/** What an overlay gives the button that dismisses it; `Button` takes the same */
export interface CloseButtonProps {
  /** The `closeLabel` of the container, for a button that shows only a mark */
  accessibilityLabel: string
  onPress: () => void
}

export interface FlowContainerProps {
  displayMode: DisplayMode
  dismissable: boolean
  /**
   * Asks the owner to remove the Flow; an overlay stays open until the owner does
   *
   * One gesture asks once. When this returns a promise, the overlay also does not ask again before
   * that settles, so return the promise of a dismissal that takes time.
   */
  onDismiss: () => void | Promise<void>
  instanceId: string
  /** Names an overlay; without it the overlay is named by the first heading `Text` inside it */
  accessibilityLabel?: string
  /** Label of the button that dismisses an overlay */
  closeLabel?: string
  /** Draws the button that dismisses an overlay, in place of the kit's own */
  closeButton?: ComponentType<CloseButtonProps>
  children?: ReactNode
}

/** The space at each edge of the screen that a system bar or a notch takes, in pixels */
export interface SafeAreaInsets {
  readonly top: number
  readonly right: number
  readonly bottom: number
  readonly left: number
}

export interface OverlayHostProps {
  /** For React Native: what `useSafeAreaInsets` of `react-native-safe-area-context` returns */
  insets?: SafeAreaInsets
  children?: ReactNode
}

export interface ThemeProviderProps {
  theme?: Theme
  children?: ReactNode
}

export interface PlatformInfo {
  readonly OS: 'web' | 'ios' | 'android'
}
