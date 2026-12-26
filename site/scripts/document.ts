import MarkdownIt from 'markdown-it'
import { createSlugger } from './slug.ts'

type Token = ReturnType<MarkdownIt['parse']>[number]

/** Something wrong in a document, at a line counted from 1 */
export interface Problem {
  path: string
  line: number
  message: string
}

export interface CodeBlock {
  language: string
  /** What follows the language after the three backticks */
  info: string
  code: string
  /** Of the opening fence */
  line: number
  /** Columns the document has before the code, as in a block inside a list */
  indent: number
}

export interface Comment {
  text: string
  line: number
}

export interface Link {
  target: string
  line: number
}

/** What the checks read from a Markdown file. Paths are from the root of the repo */
export interface Document {
  path: string
  lines: string[]
  /** Code blocks and HTML comments, in the order of the document */
  parts: ({ type: 'code'; block: CodeBlock } | { type: 'comment'; comment: Comment })[]
  links: Link[]
  inlineCode: { code: string; line: number }[]
  anchors: Set<string>
}

const parser = new MarkdownIt({ html: true })

export function parseDocument(path: string, text: string): Document {
  const lines = text.split(/\r?\n/)
  const document: Document = {
    path,
    lines,
    parts: [],
    links: [],
    inlineCode: [],
    anchors: new Set(),
  }
  const slug = createSlugger()
  const tokens = parser.parse(withoutFrontmatter(lines).join('\n'), {})

  // The cells of a table have no lines of their own, only its rows do
  let range: [number, number] = [0, 0]
  tokens.forEach((token, index) => {
    if (token.map) range = token.map
    const [start, end] = range
    const lineOf = (needle: string) => {
      const line = lines.slice(start, end).findIndex((candidate) => candidate.includes(needle))
      return start + Math.max(line, 0) + 1
    }

    if (token.type === 'fence') {
      document.parts.push({ type: 'code', block: codeBlock(token, start, lines) })
    } else if (token.type === 'html_block') {
      if (token.content.trimStart().startsWith('<!--')) {
        const [comment = ''] = token.content.trimStart().slice('<!--'.length).split('-->')
        document.parts.push({ type: 'comment', comment: { text: comment, line: start + 1 } })
      } else {
        readHtml(token.content, document, lineOf)
      }
    } else if (token.type === 'heading_open') {
      document.anchors.add(slug(plainText(tokens[index + 1]?.children ?? [])))
    } else if (token.type === 'inline') {
      for (const child of token.children ?? []) {
        const target = child.attrGet(child.type === 'image' ? 'src' : 'href')
        if (target !== null) {
          // The parser encodes what the document has as it is
          const written = lineOf(target) > start + 1 ? target : safelyDecoded(target)
          document.links.push({ target, line: lineOf(written) })
        }
        if (child.type === 'code_inline') {
          document.inlineCode.push({ code: child.content, line: lineOf(child.content) })
        }
        if (child.type === 'html_inline') readHtml(child.content, document, lineOf)
      }
    }
  })
  return document
}

/** The text of the first heading, which names the page */
export function titleOf(text: string): string | undefined {
  const tokens = parser.parse(withoutFrontmatter(text.split(/\r?\n/)).join('\n'), {})
  const heading = tokens.findIndex(({ type }) => type === 'heading_open')
  if (heading === -1) return undefined
  return plainText(tokens[heading + 1]?.children ?? [])
}

const maximumDescriptionLength = 200

/** What the page is about: whole sentences from the start of its first paragraph */
export function descriptionOf(text: string): string | undefined {
  const tokens = parser.parse(withoutFrontmatter(text.split(/\r?\n/)).join('\n'), {})
  const start = tokens.findIndex(({ type, level }) => type === 'paragraph_open' && level === 0)
  if (start === -1) return undefined
  const paragraph = plainText(tokens[start + 1]?.children ?? [])
  const [first = '', ...others] = paragraph.split(/(?<=[.!?:])\s+(?=[A-Z])/)
  let description = first
  for (const sentence of others) {
    // The last one may only introduce the sample below it
    const isTooLong = description.length + 1 + sentence.length > maximumDescriptionLength
    if (isTooLong || sentence.endsWith(':')) break
    description += ` ${sentence}`
  }
  return description
}

function codeBlock(token: Token, start: number, lines: string[]): CodeBlock {
  const [, language = '', info = ''] = /^([\w-]*)(.*)$/s.exec(token.info.trim()) ?? []
  return {
    language,
    info: info.trim(),
    code: token.content,
    line: start + 1,
    indent: Math.max(lines[start]?.search(/[`~]/) ?? 0, 0),
  }
}

function readHtml(html: string, document: Document, lineOf: (text: string) => number): void {
  for (const [, name = '', value = ''] of html.matchAll(/\s(id|name|href|src)="([^"]*)"/g)) {
    if (name === 'id' || name === 'name') document.anchors.add(value)
    else document.links.push({ target: value, line: lineOf(value) })
  }
}

function plainText(tokens: Token[]): string {
  return tokens
    .filter(({ type }) => type === 'text' || type === 'code_inline' || type === 'softbreak')
    .map(({ type, content }) => (type === 'softbreak' ? ' ' : content))
    .join('')
}

/** Blank lines in place of the frontmatter, so that line numbers stay right */
function withoutFrontmatter(lines: string[]): string[] {
  const end = lines[0] === '---' ? lines.indexOf('---', 1) : -1
  return lines.map((line, index) => (index <= end ? '' : line))
}

function safelyDecoded(target: string): string {
  try {
    return decodeURI(target)
  } catch {
    return target
  }
}
