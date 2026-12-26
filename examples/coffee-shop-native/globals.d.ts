declare module '*.ttf' {
  /** The number Metro gives an asset */
  const asset: number
  export default asset
}

/** For the source of @intentflow/react, which uses it only where there is one */
declare const reportError: ((error: unknown) => void) | undefined
