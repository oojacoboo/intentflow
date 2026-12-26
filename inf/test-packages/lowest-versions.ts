/** Prints the lowest version of Node, and of each peer, that the packages' manifests allow: a name and a version a line */
import { globSync, readFileSync } from 'node:fs'

interface Manifest {
  engines: { node: string }
  peerDependencies?: Record<string, string>
}

const lowest = new Map<string, string>()
for (const path of globSync('packages/*/package.json')) {
  const { engines, peerDependencies } = JSON.parse(readFileSync(path, 'utf8')) as Manifest
  for (const [name, range] of Object.entries({ node: engines.node, ...peerDependencies })) {
    // The project does not have React Native, which needs a bundler of its own
    if (name === 'react-native' || range.startsWith('workspace:')) continue
    const version = /^(?:\^|>=)(\d+\.\d+\.\d+)$/.exec(range)?.[1]
    if (version === undefined) throw new Error(`${path}: cannot read the range ${range} of ${name}`)
    const other = lowest.get(name)
    if (other !== undefined && other !== version) {
      throw new Error(`${path}: ${name} starts at ${version}, and at ${other} in another package`)
    }
    lowest.set(name, version)
  }
}

for (const [name, version] of lowest) console.log(name, version)
