import { defaultServerConditions } from 'vite'
import { reactNative } from 'vitest-native'
import { defineProject } from 'vitest/config'

const conditions = [
  '@intentflow/source',
  ...defaultServerConditions.filter((condition) => condition !== 'module'),
]

// Runs React Native's own JavaScript in Node; only the native side below it is replaced
export default defineProject({
  plugins: [reactNative({ engine: 'native' })],
  ssr: { resolve: { conditions } },
  test: {
    name: 'ui-native',
    include: ['src/native/**/*.test.{ts,tsx}'],
    restoreMocks: true,
  },
})
