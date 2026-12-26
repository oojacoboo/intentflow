import AsyncStorage from '@react-native-async-storage/async-storage'

export interface Kept<Value> {
  /** As it was when the app started */
  initial: Value
  /** Writes what `read` gives by then, one after the other: a device may finish two writes in either order */
  keep: (read: () => Value) => void
}

/** Opens what outlasts the app under a key. Without a storage that answers, it is `none` and nothing is kept */
export async function openKept<Value>(key: string, none: Value): Promise<Kept<Value>> {
  let writing = Promise.resolve()
  return {
    initial: await read(key, none),
    keep(current) {
      writing = writing.then(async () => {
        await AsyncStorage.setItem(key, JSON.stringify(current())).catch(() => {})
      })
    },
  }
}

async function read<Value>(key: string, none: Value): Promise<Value> {
  try {
    const kept = await AsyncStorage.getItem(key)
    return kept === null ? none : (JSON.parse(kept) as Value)
  } catch {
    return none
  }
}
