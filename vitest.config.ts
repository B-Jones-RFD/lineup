import { playwright } from '@vitest/browser-playwright'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'node',
          include: ['tests/**/*.test.ts'],
          // Type tests (tests/*.test-d.ts) run with the Node suite, checked
          // against tests/tsconfig.json.
          typecheck: {
            enabled: true,
            include: ['tests/**/*.test-d.ts'],
            tsconfig: './tests/tsconfig.json',
          },
        },
      },
      {
        test: {
          name: 'browser',
          include: ['tests/**/*.test.ts'],
          // The package claims browsers, so the suite also runs in Chromium
          // and WebKit. Tests that need Node go in *.node.test.ts, which this
          // run skips.
          exclude: ['tests/**/*.node.test.ts', 'tests/floor/**'],
          browser: {
            enabled: true,
            provider: playwright(),
            // Headless locally too, so pnpm run test:browser behaves as in CI.
            headless: true,
            instances: [{ browser: 'chromium' }, { browser: 'webkit' }],
          },
        },
      },
    ],
  },
})
