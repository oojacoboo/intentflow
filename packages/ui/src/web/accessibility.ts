import type { AccessibilityProps, AccessibilityRole } from '../types.ts'

const ariaRoles: Readonly<Partial<Record<AccessibilityRole, string>>> = {
  header: 'heading',
  image: 'img',
}

export function ariaAttributes({
  accessibilityLabel,
  accessibilityRole,
  accessibilityHint,
  testID,
}: AccessibilityProps) {
  return {
    'aria-label': accessibilityLabel,
    'aria-description': accessibilityHint,
    role: accessibilityRole && (ariaRoles[accessibilityRole] ?? accessibilityRole),
    'data-testid': testID,
  }
}
