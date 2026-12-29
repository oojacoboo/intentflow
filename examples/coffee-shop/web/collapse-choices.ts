const key = 'coffee-shop.collapsed'

/** What the customer opened or collapsed by hand in this tab, by instanceId */
export function readChoices(): Record<string, boolean> {
  return JSON.parse(sessionStorage.getItem(key) ?? '{}') as Record<string, boolean>
}

export function keepChoice(instanceId: string, isCollapsed: boolean): void {
  sessionStorage.setItem(key, JSON.stringify({ ...readChoices(), [instanceId]: isCollapsed }))
}

/** For a new chat, in which none of these Flows is */
export function forgetChoices(): void {
  sessionStorage.removeItem(key)
}

export function forgetChoice(instanceId: string): void {
  const { [instanceId]: _, ...others } = readChoices()
  sessionStorage.setItem(key, JSON.stringify(others))
}
