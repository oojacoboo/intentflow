import type { Document, Problem } from './document.ts'

const shells = new Set(['sh', 'bash', 'shell', 'zsh', 'console'])

/** The recipes that a Makefile has */
export function recipesOf(makefile: string): Set<string> {
  return new Set(
    [...makefile.matchAll(/^([a-zA-Z\d][\w-]*)[ \t]*:(?!=)/gm)].map(([, name = '']) => name),
  )
}

/** The recipes that a line of shell runs with `make` in the root of the repo */
export function recipesIn(command: string): string[] {
  return command.split(/&&|\|\||[;|]/).flatMap((part) => {
    const words = part.trim().replace(/^\$ /, '').split(/\s+/)
    while (/^\w+=/.test(words[0] ?? '')) words.shift()
    if (words.shift() !== 'make') return []
    const comment = words.findIndex((word) => word.startsWith('#'))
    const goals = comment === -1 ? words : words.slice(0, comment)
    // Another Makefile
    if (goals.some((word) => /^(-C|-f|--directory|--file)/.test(word))) return []
    // Neither a variable, nor an option, nor a placeholder such as <recipe>
    return goals.filter((word) => /^[a-zA-Z\d][\w-]*$/.test(word))
  })
}

/** Checks that the Makefile has every recipe that a document tells the reader to run */
export function checkRecipes(document: Document, recipes: Set<string>): Problem[] {
  const commands = document.inlineCode.map(({ code, line }) => ({ command: code, line }))
  for (const part of document.parts) {
    if (part.type !== 'code' || !shells.has(part.block.language)) continue
    const { code, line } = part.block
    code.split('\n').forEach((command, index) => commands.push({ command, line: line + index + 1 }))
  }
  return commands.flatMap(({ command, line }) =>
    recipesIn(command)
      .filter((recipe) => !recipes.has(recipe))
      .map((recipe) => ({
        path: document.path,
        line,
        message: `make ${recipe}: the Makefile has no such recipe`,
      })),
  )
}
