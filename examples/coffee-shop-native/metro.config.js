import { getDefaultConfig } from 'expo/metro-config'

const config = getDefaultConfig(import.meta.dirname)
const { resolver } = config

// The dev server reads workspace packages from source; a build uses what they publish
if (process.env['BUILD_FROM_SOURCE']) {
  resolver.unstable_conditionNames = ['@intentflow/source', ...resolver.unstable_conditionNames]
}

// Without it `zod/mini` leads to other files than `zod` does, and the app has the library twice
resolver.unstable_resolveExportsFromPackageRoot = true

// Each would be in the bundle without a word, so a build fails instead. A Node module does so by itself
resolver.blockList = [
  resolver.blockList,
  // Installed for the web page
  /\/node_modules\/react-dom\//,
  // The second copy of what is bundled as ES modules
  /\/node_modules\/(zod\/.*\.cjs|rxjs\/dist\/cjs\/.*)$/,
].flat()

export default config
