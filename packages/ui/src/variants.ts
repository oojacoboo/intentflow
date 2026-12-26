import type {
  ButtonVariant,
  CardVariant,
  StyleProps,
  TextStyleProps,
  TextVariant,
} from './types.ts'

export const textVariants: Readonly<Record<TextVariant, TextStyleProps>> = {
  body: { fontSize: '$4' },
  heading: { fontSize: '$7', fontWeight: 'bold', fontFamily: '$heading' },
  label: { fontSize: '$3', fontWeight: 600 },
  caption: { fontSize: '$2', color: '$textMuted' },
  bold: { fontSize: '$4', fontWeight: 'bold' },
}

export const buttonBase: StyleProps = {
  paddingHorizontal: '$4',
  paddingVertical: '$2',
  gap: '$2',
  minHeight: 44,
  borderWidth: 1,
  borderRadius: '$md',
}

export const buttonVariants: Readonly<
  Record<ButtonVariant, StyleProps & Pick<TextStyleProps, 'color'>>
> = {
  primary: { backgroundColor: '$primary', borderColor: '$primary', color: '$onPrimary' },
  secondary: { backgroundColor: '$background', borderColor: '$secondary', color: '$secondary' },
  destructive: { backgroundColor: '$error', borderColor: '$error', color: '$onError' },
  ghost: { backgroundColor: 'transparent', borderColor: 'transparent', color: '$text' },
}

export const cardBase: StyleProps = {
  padding: '$4',
  gap: '$3',
  borderWidth: 1,
  borderRadius: '$lg',
}

export const cardVariants: Readonly<Record<CardVariant, StyleProps>> = {
  default: { backgroundColor: '$background', borderColor: '$border' },
  subtle: { backgroundColor: '$surface', borderColor: 'transparent' },
  highlight: { backgroundColor: '$surface', borderColor: '$primary' },
  success: { backgroundColor: '$surface', borderColor: '$success' },
  error: { backgroundColor: '$surface', borderColor: '$error' },
}

// $border is too faint to mark where a control is (WCAG 1.4.11), so fields are outlined in $textMuted
export const inputControl: StyleProps & TextStyleProps = {
  padding: '$3',
  minHeight: 44,
  borderWidth: 1,
  borderColor: '$textMuted',
  borderRadius: '$md',
  backgroundColor: '$background',
  color: '$text',
  fontSize: '$4',
}
