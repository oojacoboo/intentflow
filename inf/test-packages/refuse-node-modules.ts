import { isBuiltin } from 'node:module'
import type { Plugin } from 'vite'

/** Vite replaces a Node module with an empty one and only warns */
export const refuseNodeModules: Plugin = {
  name: 'refuse-node-modules',
  enforce: 'pre',
  resolveId(id, importer) {
    if (isBuiltin(id)) this.error(`${importer} imports ${id}`)
  },
}
