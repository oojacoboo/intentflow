import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Where program-server.ts installs the stub, which notes there what each start of it was given */
export const programFolder = join(tmpdir(), 'coffee-shop-e2e-program')
