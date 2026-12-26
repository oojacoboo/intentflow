const key = 'collapsed-flows'

/** What the user opened or collapsed by hand, by instanceId */
export function readChoices(): Record<string, boolean> {
  return JSON.parse(sessionStorage.getItem(key) ?? '{}') as Record<string, boolean>
}

export function keepChoice(instanceId: string, isCollapsed: boolean): void {
  sessionStorage.setItem(key, JSON.stringify({ ...readChoices(), [instanceId]: isCollapsed }))
}

export function forgetChoice(instanceId: string): void {
  const { [instanceId]: _, ...others } = readChoices()
  sessionStorage.setItem(key, JSON.stringify(others))
}
