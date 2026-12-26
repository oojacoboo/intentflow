import { defineConfig, devices } from '@playwright/test'

// Not the port of `make start-site`
const url = 'http://127.0.0.1:4150/'

/** Opens site/dist as it will be deployed, so `make build-site` comes first */
export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env['CI']),
  reporter: [['list']],
  use: { ...devices['Desktop Chrome'], baseURL: url, trace: 'retain-on-failure' },
  webServer: {
    command: 'pnpm exec vitepress preview --host 127.0.0.1 --port 4150',
    url,
    reuseExistingServer: false,
  },
})
