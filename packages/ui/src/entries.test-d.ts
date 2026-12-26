import type * as native from './index.native.ts'
import type * as web from './index.ts'

type Native = typeof native
type Web = typeof web

// Both platforms share the web entry's declarations, so each entry has to fit the other's
export const webAsNative = (entry: Web): Native => entry
export const nativeAsWeb = (entry: Native): Web => entry

// A component that lacks an optional prop still fits, so the types are compared as well
type IsSame<First, Second> =
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- TypeScript compares two unresolved conditions by identity
  (<Probe>() => Probe extends First ? 1 : 2) extends <Probe>() => Probe extends Second ? 1 : 2
    ? true
    : false

type Difference = {
  [Name in keyof Web]: IsSame<Web[Name], Native[Name]> extends true ? never : Name
}[keyof Web]

export const noDifference = (name: Difference): never => name
