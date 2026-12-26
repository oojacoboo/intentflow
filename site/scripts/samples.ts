import { posix } from 'node:path'
import type { CodeBlock, Document, Problem } from './document.ts'

/** One TypeScript file made from the samples of a document */
export interface SampleModule {
  /** Of the document it comes from */
  document: string
  /** Within the folder of the document */
  path: string
  /** The document's line and indent for each line of the module */
  lines: { code: string; line: number; indent: number }[]
  /** It adds types to a package or to the global scope, which other samples must not see */
  isIsolated: boolean
}

export interface Samples {
  modules: SampleModule[]
  blockCount: number
  skippedCount: number
  problems: Problem[]
}

const languages: Record<string, 'ts' | 'tsx'> = { ts: 'ts', typescript: 'ts', tsx: 'tsx' }

interface Draft {
  name?: string
  /** Of the first block, which names a module that has no name */
  line: number
  extension: 'ts' | 'tsx'
  lines: SampleModule['lines']
}

/** Reads the TypeScript samples of a document. site/README.md explains the conventions */
export function samplesOf(document: Document): Samples {
  const drafts: Draft[] = []
  const problems: Problem[] = []
  let blockCount = 0
  let skippedCount = 0
  let previous: Draft | 'ignored' | undefined
  let setup: { lines: SampleModule['lines']; line: number } | undefined
  let nextName: { name: string; line: number } | undefined

  const report = (line: number, message: string) =>
    problems.push({ path: document.path, line, message })
  const named = (name: string) => drafts.find((draft) => draft.name === name)
  const add = (draft: Draft) => {
    const taken = draft.name === undefined ? undefined : named(draft.name)
    if (taken) {
      report(
        draft.line,
        `${draft.name} is already the sample on line ${taken.line}; add "continue" to extend it`,
      )
    }
    drafts.push(draft)
    return draft
  }

  for (const part of document.parts) {
    if (part.type === 'comment') {
      const { text, line } = part.comment
      const directive = /^\s*sample\b[ \t]*(\S*)[ \t]*(\S*)[ \t]*(?:\r?\n|$)/.exec(text)
      if (!directive) continue
      const [first, kind, name] = directive
      const lines = linesOf(text.slice(first.length), line + 1, 0)
      const hasCode = lines.some(({ code }) => code.trim() !== '')
      if (kind === 'setup' && !name && hasCode) {
        setup = { lines: [...(setup?.lines ?? []), ...lines], line }
      } else if (kind === 'file' && name && isModuleName(name)) {
        if (hasCode) add({ name, line, extension: extensionOf(name), lines })
        else nextName = { name, line }
      } else {
        report(line, 'write "sample setup" with code below it, or "sample file <name>.ts"')
      }
      continue
    }

    const { block } = part
    const extension = languages[block.language]
    if (!extension) continue
    blockCount += 1
    const { words, label, unknown } = readInfo(block.info)
    if (unknown.length > 0) {
      report(block.line, `unknown words after "${block.language}": ${unknown.join(' ')}`)
    }
    if (label !== undefined && !words.has('continue') && !isNamed(document, label, block.line)) {
      report(block.line, `no reader sees the name ${label}; say it in the text, in backticks`)
    }
    const name = nextName?.name ?? label
    const lines = [...(setup?.lines ?? []), ...linesOf(block.code, block.line + 1, block.indent)]
    const isPrepared = setup !== undefined || nextName !== undefined
    setup = undefined
    nextName = undefined

    if (words.has('ignore')) {
      skippedCount += 1
      previous = 'ignored'
      if (isPrepared) report(block.line, 'an ignored sample cannot use the comment above it')
    } else if (words.has('continue')) {
      const target = name === undefined ? previous : named(name)
      if (target === undefined || target === 'ignored') {
        report(
          block.line,
          name === undefined
            ? 'there is no checked sample before this one to continue'
            : `there is no sample ${name} before this one to continue`,
        )
        previous = add({ line: block.line, extension, lines })
      } else {
        target.lines.push(...lines)
        if (extension === 'tsx' && target.name === undefined) target.extension = 'tsx'
        previous = target
      }
    } else {
      previous = add({
        name,
        line: block.line,
        extension: name === undefined ? extension : extensionOf(name),
        lines,
      })
    }
  }

  for (const unused of [setup, nextName]) {
    if (unused) report(unused.line, 'there is no sample after this comment')
  }
  return {
    modules: drafts.map(({ name, line, extension, lines }) => ({
      document: document.path,
      path: name ?? `sample-line-${line}.${extension}`,
      lines,
      isIsolated: lines.some(({ code }) => /^\s*declare\s+(module|global)\b/.test(code)),
    })),
    blockCount,
    skippedCount,
    problems,
  }
}

/** Whether the text says the name, or the tab of a code group shows it */
function isNamed({ inlineCode, lines }: Document, name: string, line: number): boolean {
  const container = lines.slice(0, line).findLast((text) => /^\s*:::/.test(text))
  return (
    /^\s*:::\s*code-group/.test(container ?? '') || inlineCode.some(({ code }) => code === name)
  )
}

function readInfo(info: CodeBlock['info']) {
  // What VitePress reads: {1,3-5} marks lines, :line-numbers counts them, [name] is the tab or file
  const label = /\[([^\]]+)\]/.exec(info)?.[1]
  const words = info
    .replace(/\[[^\]]*\]/, ' ')
    .replace(/\{[^}]*\}/, ' ')
    .replace(/:(no-)?line-numbers(=\d+)?/, ' ')
    .split(/\s+/)
    .filter(Boolean)
  const known = new Set(['ignore', 'continue'])
  return {
    words: new Set(words),
    label: label !== undefined && isModuleName(label) ? label : undefined,
    unknown: words.filter((word) => !known.has(word)),
  }
}

function isModuleName(name: string): boolean {
  return (
    /^[\w./-]+\.tsx?$/.test(name) &&
    !name.startsWith('/') &&
    !posix.normalize(name).startsWith('..')
  )
}

function extensionOf(name: string): 'ts' | 'tsx' {
  return name.endsWith('.tsx') ? 'tsx' : 'ts'
}

function linesOf(code: string, line: number, indent: number): SampleModule['lines'] {
  return code
    .replace(/\n$/, '')
    .split('\n')
    .map((text, index) => ({ code: text, line: line + index, indent }))
}
