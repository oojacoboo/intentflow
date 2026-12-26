import { getRandomValues } from 'expo-crypto'

// The ids of Flows and messages are made with it, and React Native has none
if (typeof globalThis.crypto?.getRandomValues !== 'function') {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { ...globalThis.crypto, getRandomValues },
  })
}
