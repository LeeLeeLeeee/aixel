import { defineConfig } from '@playwright/test'
import { useTestPython } from './tests/testPython'

useTestPython()

// Electron window check (tests/e2e). Build first: npm run build.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000,
  reporter: 'list'
})
