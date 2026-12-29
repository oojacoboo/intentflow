import { defineConfig, devices } from '@playwright/test'

// Not the ports of `make start`
const agentServer = 'http://127.0.0.1:4111'
const serverMode = 'http://127.0.0.1:4110/'

const devServer = 'http://127.0.0.1:4130/'

const mcpServer = 'http://127.0.0.1:4112'
const mcpHost = 'http://127.0.0.1:4140/'
const mcpSpec = 'mcp.spec.ts'

// A second server, answered by the script in server/scripted-model.ts
const modelServer = 'http://127.0.0.1:4151'
const modelMode = 'http://127.0.0.1:4150/'
const modelSpec = 'model.spec.ts'

// A third one, answered by the stub in server/program/claude-stub.ts
const programServer = 'http://127.0.0.1:4161'
const programMode = 'http://127.0.0.1:4160/'
const programSpec = 'program.spec.ts'

const isCI = Boolean(process.env['CI'])

const viewFolder = '--outDir ../../dist/e2e-view'
const viewEnv = {
  BUILD_FROM_SOURCE: 'yes',
  MCP_VIEW_FILE: 'dist/e2e-view/index.html',
  // So that no server of a test run makes the file .env.mcp
  MCP_SECRET: 'a secret for the browser tests only',
}

const engines = {
  chromium: { desktop: devices['Desktop Chrome'], phone: devices['Pixel 7'] },
  firefox: {
    desktop: devices['Desktop Firefox'],
    // Playwright imitates a phone's browser in the other two only, so this is a small touch screen
    phone: {
      ...devices['Desktop Firefox'],
      viewport: devices['Pixel 7'].viewport,
      hasTouch: true,
    },
  },
  webkit: { desktop: devices['Desktop Safari'], phone: devices['iPhone 15'] },
}

// Set by `make test-e2e browser=`
const engine = (process.env['E2E_BROWSER'] || 'chromium') as keyof typeof engines
if (!(engine in engines)) {
  throw new Error(`No browser named "${engine}"; use ${Object.keys(engines).join(', ')} or all`)
}
const { desktop, phone } = engines[engine]

/** Builds the app from source into a folder of its own and serves it */
function app(url: string, name: string, agentUrl: string) {
  const outDir = `--outDir ../dist/e2e-${name}`
  return {
    // Vite takes a second preview of one project for a mistake, unless told otherwise
    command: `pnpm exec vite build ${outDir} && pnpm exec vite preview ${outDir} --bypass-lock`,
    env: { BUILD_FROM_SOURCE: 'yes', PORT: new URL(url).port, AGENT_URL: agentUrl },
    url,
    reuseExistingServer: false,
  }
}

export default defineConfig({
  testDir: 'e2e',
  // Of its own for each other engine, as a run empties its folder first
  outputDir: engine === 'chromium' ? 'test-results' : `test-results/${engine}`,
  fullyParallel: true,
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  reporter: [['list']],
  use: { trace: 'retain-on-failure' },
  projects: [
    {
      name: 'agent-server',
      testIgnore: [mcpSpec, modelSpec, programSpec],
      use: { ...desktop, baseURL: serverMode },
    },
    {
      name: 'mobile',
      testIgnore: modelSpec,
      grep: /@mobile/,
      use: { ...phone, baseURL: serverMode },
    },
    {
      // What `make start` serves
      name: 'dev-server',
      grep: /@dev-server/,
      use: { ...desktop, baseURL: devServer },
    },
    {
      name: 'model',
      testMatch: modelSpec,
      use: { ...desktop, baseURL: modelMode },
    },
    {
      name: 'model-mobile',
      testMatch: modelSpec,
      grep: /@mobile/,
      use: { ...phone, baseURL: modelMode },
    },
    {
      name: 'program',
      testMatch: programSpec,
      use: { ...desktop, baseURL: programMode },
    },
    {
      // The Flows inside an MCP host, which is the page in mcp-host/
      name: 'mcp',
      testMatch: mcpSpec,
      use: { ...desktop, baseURL: mcpHost },
    },
  ],
  webServer: [
    {
      command: `pnpm run build:view ${viewFolder} && pnpm run start:server`,
      env: {
        ...viewEnv,
        PORT: new URL(agentServer).port,
        MCP_PORT: new URL(mcpServer).port,
        INTENTFLOW_AGENT: 'keywords',
      },
      url: `${agentServer}/health`,
      reuseExistingServer: false,
    },
    {
      command: `pnpm run build:view ${viewFolder}-model && node --conditions=@intentflow/source e2e/scripted-server.ts`,
      env: {
        ...viewEnv,
        MCP_VIEW_FILE: 'dist/e2e-view-model/index.html',
        PORT: new URL(modelServer).port,
        MCP_PORT: '4152',
      },
      url: `${modelServer}/health`,
      reuseExistingServer: false,
    },
    {
      command: `pnpm run build:view ${viewFolder}-program && node --conditions=@intentflow/source e2e/program-server.ts`,
      env: {
        ...viewEnv,
        MCP_VIEW_FILE: 'dist/e2e-view-program/index.html',
        PORT: new URL(programServer).port,
        MCP_PORT: '4162',
      },
      url: `${programServer}/health`,
      reuseExistingServer: false,
    },
    app(modelMode, 'model', modelServer),
    app(programMode, 'program', programServer),
    app(serverMode, 'agent-server', agentServer),
    {
      command: 'pnpm run dev:web --bypass-lock',
      env: {
        PORT: new URL(devServer).port,
        VITE_CACHE_DIR: '/tmp/coffee-shop-e2e',
        AGENT_URL: agentServer,
      },
      url: devServer,
      reuseExistingServer: false,
    },
    {
      command:
        'pnpm exec vite build --config e2e/mcp-host/vite.config.ts && pnpm exec vite preview --config e2e/mcp-host/vite.config.ts',
      env: { PORT: new URL(mcpHost).port, MCP_URL: mcpServer },
      url: mcpHost,
      reuseExistingServer: false,
    },
  ],
})
