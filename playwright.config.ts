import { defineConfig } from '@playwright/test'

declare const process: { env: Record<string, string | undefined> }

// 并行会话同时跑测试时用 FE_TEST_PORT 错开端口，缺省保持 4173
const port = Number(process.env.FE_TEST_PORT ?? 4173)
const origin = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: 'tests',
  use: { baseURL: origin },
  webServer: {
    command: `npm run dev -- --host 127.0.0.1 --port ${port} --strictPort`,
    url: `${origin}/preview/`,
  },
})
