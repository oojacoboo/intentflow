import {
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
  type McpUiHostContext,
} from '@modelcontextprotocol/ext-apps'

/** Makes the page look like the host it is in. Takes the whole context, or only what changed */
export function applyHostContext(context: McpUiHostContext): void {
  const { theme, styles, containerDimensions, safeAreaInsets } = context
  if (theme) applyDocumentTheme(theme)
  if (styles?.variables) applyHostStyleVariables(styles.variables)
  if (styles?.css?.fonts) applyHostFonts(styles.css.fonts)
  if (containerDimensions) applyDimensions(containerDimensions)
  if (safeAreaInsets) {
    const { top, right, bottom, left } = safeAreaInsets
    document.body.style.padding = `${top}px ${right}px ${bottom}px ${left}px`
  }
}

/** A fixed size is filled; otherwise the content decides, up to the maximum, and the host follows it */
function applyDimensions(dimensions: NonNullable<McpUiHostContext['containerDimensions']>): void {
  const { style } = document.documentElement
  style.height = 'height' in dimensions ? '100vh' : ''
  style.maxHeight = 'maxHeight' in dimensions ? inPixels(dimensions.maxHeight) : ''
  style.width = 'width' in dimensions ? '100vw' : ''
  style.maxWidth = 'maxWidth' in dimensions ? inPixels(dimensions.maxWidth) : ''
}

function inPixels(length: number | undefined): string {
  return length === undefined ? '' : `${length}px`
}
