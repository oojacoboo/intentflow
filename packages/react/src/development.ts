// Bundlers replace this expression; it has no type here because the package also runs without Node
declare const process: { env: { NODE_ENV?: string } }

function isDevelopment(): boolean {
  try {
    return process.env.NODE_ENV !== 'production'
  } catch {
    // A browser that loads the package without a bundler
    return false
  }
}

/** Tells a developer about something the user never sees */
export function warnInDevelopment(message: string, ...details: unknown[]): void {
  if (isDevelopment()) console.warn(`[intentflow] ${message}`, ...details)
}
