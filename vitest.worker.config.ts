import { cloudflareTest } from '@cloudflare/vitest-plugin'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: './wrangler.jsonc' },
      // Test-only fake secrets. Real values are provided as Worker secrets at
      // deploy time and are never committed.
      miniflare: {
        bindings: {
          CFILES_ADMIN_USERNAME: 'admin',
          CFILES_ADMIN_PASSWORD: 'admin-test-password',
          CFILES_SESSION_SECRET: 'session-test-secret',
          CFILES_TOKEN_SECRET: 'token-test-secret',
          // 固定测试中的公开地址，避免本地 .dev.vars 的 CFILES_PUBLIC_ORIGIN
          // 泄漏进测试环境、让 token URL 断言依赖开发机配置。
          CFILES_PUBLIC_ORIGIN: 'https://example.com',
        },
      },
    }),
  ],
  test: {
    include: ['tests/worker/**/*.test.ts'],
    setupFiles: ['./tests/setup.ts'],
  },
})
