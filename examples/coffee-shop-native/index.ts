// First, as modules below it may take random values as they load
// oxlint-disable-next-line import/no-unassigned-import -- it installs a global
import './random-values.ts'
import { registerRootComponent } from 'expo'
import { Root } from './screen/root.tsx'

registerRootComponent(Root)
