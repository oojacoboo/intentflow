import { defaultTheme } from '../theme.ts'
import { themeVariables } from './style.ts'

const defaultVariables = /* @__PURE__ */ Object.entries(
  /* @__PURE__ */ themeVariables(defaultTheme),
)
  .map(([name, value]) => `${name}:${value}`)
  .join(';')

// `:where` keeps what an application may set as weak as one class name
const css = `
:root,:host{${defaultVariables}}
.if-box{box-sizing:border-box;border:0 solid;min-width:0}
.if-stack{display:flex}
.if-text{display:block;margin:0;color:var(--if-colors-text);font-family:var(--if-fonts-body);line-height:1.5}
h2.if-text{line-height:1.25}
.if-button{display:inline-flex;align-items:center;justify-content:center;margin:0;font-family:var(--if-fonts-body);font-size:var(--if-fontSizes-4);font-weight:600;line-height:1.5;cursor:pointer}
.if-button:hover:not(:disabled,[aria-disabled=true]){background-origin:border-box;background-image:linear-gradient(color-mix(in srgb,currentColor 12%,transparent) 0 100%)}
.if-button:disabled,.if-button[aria-disabled=true]{opacity:.5;cursor:not-allowed}
.if-text .if-text,.if-button .if-text,.if-link .if-text{display:inline}
.if-button .if-text,.if-link .if-text{color:inherit}
.if-link{color:var(--if-colors-primary);font-family:var(--if-fonts-body);line-height:1.5}
.if-button:focus-visible,.if-link:focus-visible,.if-input:focus-visible,.if-table-scroll:focus-visible{outline:2px solid var(--if-colors-primary);outline-offset:2px}
.if-field{display:flex;flex-direction:column}
.if-input{width:100%;margin:0;font-family:var(--if-fonts-body);line-height:1.25}
.if-input::placeholder{color:var(--if-colors-textMuted);opacity:1}
.if-input:disabled{opacity:.5;cursor:not-allowed}
.if-separator{width:100%;height:1px;margin:0;background-color:var(--if-colors-border)}
.if-spinner{display:inline-block;flex:none;border:2px solid;border-right-color:transparent;border-radius:50%;animation:if-spin .8s linear infinite}
@keyframes if-spin{to{transform:rotate(1turn)}}
@media (prefers-reduced-motion:reduce){.if-spinner{animation-duration:4s}}
.if-list{display:flex;flex-direction:column;margin:0;padding:0;list-style:none}
ol.if-list{padding-left:2em;list-style:decimal}
.if-list,.if-table{color:var(--if-colors-text);font-family:var(--if-fonts-body);font-size:var(--if-fontSizes-4);line-height:1.5}
.if-table-scroll{max-width:100%;overflow-x:auto}
.if-table{width:100%;border-collapse:collapse}
.if-table caption{padding:var(--if-spacing-2);color:var(--if-colors-textMuted);font-size:var(--if-fontSizes-2);text-align:left}
.if-table th,.if-table td{padding:var(--if-spacing-2);border-bottom:1px solid var(--if-colors-border);vertical-align:top}
.if-table th{font-weight:600}
.if-dialog{padding:0;border:0;overflow:auto;overscroll-behavior:contain;color:var(--if-colors-text);background-color:var(--if-colors-background);font-family:var(--if-fonts-body)}
.if-dialog:where([open]){display:flex;flex-direction:column}
.if-dialog::backdrop{background:rgb(0 0 0/.5)}
.if-dialog-panel{display:flex;flex:1 0 auto;flex-direction:column;gap:var(--if-spacing-2);padding:var(--if-spacing-4);padding-bottom:max(var(--if-spacing-4),env(safe-area-inset-bottom))}
.if-dialog-close{position:sticky;top:var(--if-spacing-2);z-index:1;align-self:flex-end;margin:calc(-1*var(--if-spacing-2)) calc(-1*var(--if-spacing-2)) 0 0;border-radius:var(--if-radii-md);background-color:var(--if-colors-background)}
.if-dialog-modal{width:32rem;max-width:calc(100% - 2rem);max-height:calc(100dvh - 2rem);margin:auto;border-radius:var(--if-radii-lg)}
.if-dialog-sheet{width:100%;max-width:100%;max-height:85dvh;margin:auto 0 0;border-radius:var(--if-radii-lg) var(--if-radii-lg) 0 0}
@media (min-width:40rem){.if-dialog-sheet{width:28rem;height:100dvh;max-height:100dvh;margin:0 0 0 auto;border-radius:0}}
.if-dialog-fullscreen{width:100%;max-width:100%;height:100dvh;max-height:100dvh;margin:0}
html:has(.if-dialog[open]){overflow:hidden}
`

/**
 * Default tokens and the rules inline styles cannot express, such as hover and focus
 *
 * Every primitive renders it, so each works with no provider; React keeps one copy in the document.
 */
export function BaseStyle() {
  return (
    <style href="intentflow-ui" precedence="intentflow">
      {css}
    </style>
  )
}
