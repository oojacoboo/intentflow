import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { colors } from './design.ts'
import * as marks from './mark-paths.ts'

const readShared = (file: string) =>
  readFileSync(join(import.meta.dirname, '../../coffee-shop/components', file), 'utf8')

/** React Native has no `rgb(255 255 255 / 0.18)`, only the older `rgba(255, 255, 255, 0.18)` */
const withCommas = (color: string) =>
  color.replace(/^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/, 'rgba($1, $2, $3, $4)')

test('the colors are the ones of the web page', () => {
  const tokens = Object.fromEntries(
    [...readShared('tokens.css').matchAll(/--([\w-]+): ([^;]+);/g)].map(([, name = '', value]) => [
      name.replaceAll(/-(\w)/g, (_, letter: string) => letter.toUpperCase()),
      withCommas(value ?? ''),
    ]),
  )
  expect(tokens).toMatchObject(colors)
})

test('the marks are drawn with the strokes of the web page', () => {
  const drawings = readShared('marks.tsx')
  for (const path of Object.values(marks).flat()) expect(drawings).toContain(path)
})
