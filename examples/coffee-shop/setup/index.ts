import { canAsk, configure, skipped } from './configure.ts'
import { environmentFile } from './environment-file.ts'

const terminal = {
  isInputTerminal: process.stdin.isTTY,
  isOutputTerminal: process.stdout.isTTY,
  ci: process.env['CI'],
}

if (canAsk(terminal)) {
  await configure({ path: environmentFile })
} else {
  console.log(skipped)
}
