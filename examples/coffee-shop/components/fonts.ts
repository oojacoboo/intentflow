import handwritten from '@fontsource/covered-by-your-grace/files/covered-by-your-grace-latin-400-normal.woff2'
import printed from '@fontsource-variable/libre-franklin/files/libre-franklin-latin-wght-normal.woff2'

const fonts = [
  { family: 'Libre Franklin', url: printed, weight: '100 900' },
  { family: 'Covered By Your Grace', url: handwritten, weight: '400' },
]

/** Registers the shop's fonts, which the browser fetches when a text first needs them */
export function loadFonts() {
  for (const { family, url, weight } of fonts) {
    document.fonts.add(new FontFace(family, sourceOf(url), { weight, display: 'swap' }))
  }
}

/** An MCP host blocks fonts by address, data addresses included, so an embedded one is given as bytes */
function sourceOf(url: string): string | ArrayBuffer {
  if (!url.startsWith('data:')) return `url("${url}")`
  const bytes = atob(url.slice(url.indexOf(',') + 1))
  return Uint8Array.from(bytes, (byte) => byte.charCodeAt(0)).buffer
}
