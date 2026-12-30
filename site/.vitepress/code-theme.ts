import type { MarkdownOptions } from 'vitepress'

type Colors = Record<'text' | 'keyword' | 'string' | 'constant' | 'comment', string>

/** The colors of code. Its grounds are in theme/style.css */
export const codeTheme = {
  light: themeOf('light', {
    text: '#13220f',
    keyword: '#3f6b00',
    string: '#00665a',
    constant: '#7a4a00',
    comment: '#5e6a57',
  }),
  dark: themeOf('dark', {
    text: '#eff8e0',
    keyword: '#c8f438',
    string: '#8fdcc6',
    constant: '#f0c987',
    comment: '#9aa98d',
  }),
} satisfies MarkdownOptions['theme']

function themeOf(type: 'light' | 'dark', colors: Colors) {
  return {
    name: `intentflow-${type}`,
    type,
    fg: colors.text,
    settings: [
      { settings: { foreground: colors.text } },
      {
        scope: ['keyword', 'storage', 'entity.name.tag', 'support.class.component'],
        settings: { foreground: colors.keyword },
      },
      { scope: ['string'], settings: { foreground: colors.string } },
      {
        scope: ['constant.numeric', 'constant.language', 'constant.character'],
        settings: { foreground: colors.constant },
      },
      { scope: ['comment'], settings: { foreground: colors.comment } },
      {
        // Inside the scopes above, but no words of the language and no text: =, =>, ${name}, the
        // arguments of a command and the keys of JSON
        scope: [
          'keyword.operator.assignment',
          'keyword.operator.type',
          'keyword.operator.optional',
          'keyword.operator.rest',
          'keyword.operator.spread',
          'keyword.operator.logical',
          'keyword.operator.comparison',
          'keyword.operator.relational',
          'keyword.operator.arithmetic',
          'keyword.operator.ternary',
          'storage.type.function.arrow',
          'meta.template.expression',
          'string.unquoted',
          'support.type.property-name',
        ],
        settings: { foreground: colors.text },
      },
    ],
  }
}
