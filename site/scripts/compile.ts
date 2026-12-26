import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import type { Problem } from './document.ts'
import type { SampleModule } from './samples.ts'

/** Type-checks the samples against the source of the workspace, in a folder that is gone afterwards */
export async function compileSamples(root: string, modules: SampleModule[]): Promise<Problem[]> {
  if (modules.length === 0) return []
  const folder = await mkdtemp(join(tmpdir(), 'check-docs-'))
  try {
    await symlink(join(root, 'site/node_modules'), join(folder, 'node_modules'))
    await writeFile(join(folder, 'package.json'), '{ "type": "module" }')
    for (const module of modules) {
      const path = join(folder, pathOf(module))
      await mkdir(dirname(path), { recursive: true })
      await writeFile(path, module.lines.map(({ code }) => code).join('\n'))
    }

    const outputs = await Promise.all(
      programsOf(modules).map(async (program, index) => {
        const config = join(folder, `tsconfig.${index}.json`)
        await writeFile(config, JSON.stringify(configOf(root, program.map(pathOf))))
        return typeCheck(join(root, 'site/node_modules/.bin/tsc'), config, folder)
      }),
    )
    const byPath = new Map(modules.map((module) => [pathOf(module), module]))
    return outputs.flatMap((output) =>
      readErrors(output, (path) => byPath.get(path) ?? relative(root, join(folder, path))),
    )
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
}

/**
 * One program for each document, because the compiler looks at no types as long as a program has a
 * syntax error. Types added to a package count for the whole program, so a sample that does so gets
 * one of its own
 */
function programsOf(modules: SampleModule[]): SampleModule[][] {
  const shared = Map.groupBy(
    modules.filter(({ isIsolated }) => !isIsolated),
    ({ document }) => document,
  )
  const isolated = modules.filter(({ isIsolated }) => isIsolated)
  return [...shared.values(), ...isolated.map((module) => [module])]
}

/** Turns what the compiler printed into problems of the documents that the samples come from */
export function readErrors(
  output: string,
  sourceOf: (path: string) => SampleModule | string,
): Problem[] {
  const problems: Problem[] = []
  for (const text of output.split('\n')) {
    const [, path, row, column, message] =
      /^(.+?)\((\d+),(\d+)\): error (TS\d+: .*)$/.exec(text) ?? []
    if (path !== undefined && message !== undefined) {
      const source = sourceOf(path)
      if (typeof source === 'string') {
        problems.push({ path: source, line: Number(row), message })
      } else {
        const origin = source.lines[Number(row) - 1] ?? source.lines.at(-1)
        const position = Number(column) + (origin?.indent ?? 0)
        problems.push({
          path: source.document,
          line: origin?.line ?? 1,
          message: `${message} (column ${position})`,
        })
      }
    } else if (text.startsWith(' ') && problems.length > 0) {
      const last = problems.at(-1)
      if (last) last.message += `\n    ${text.trimEnd()}`
    } else if (text.trim() !== '') {
      throw new Error(`The compiler could not check the samples: ${text}`)
    }
  }
  return problems
}

function pathOf({ document, path }: SampleModule): string {
  return join(document, path)
}

function configOf(root: string, files: string[]) {
  return {
    extends: join(root, 'tsconfig.base.json'),
    compilerOptions: {
      noEmit: true,
      lib: ['es2023', 'dom'],
      jsx: 'react-jsx',
      types: ['node', 'vite/client'],
      declaration: false,
      declarationMap: false,
      moduleDetection: 'force',
      // For what the reader does not see: a sample can use a Flow of the repo itself
      paths: { 'repo/*': [join(root, '*')] },
      rewriteRelativeImportExtensions: false,
      allowImportingTsExtensions: true,
    },
    files,
  }
}

function typeCheck(compiler: string, config: string, folder: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      compiler,
      ['--project', config, '--pretty', 'false'],
      { cwd: folder, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && stdout.trim() === '') reject(new Error(stderr || error.message))
        else resolve(stdout)
      },
    )
  })
}
