import { defineConfig } from '@playwright/test'
import { useTestPython } from './tests/testPython'

useTestPython({ optional: true })
// Keep Electron launches on the user data and libraries each test sets up.
delete process.env.AIXEL_USER_DATA
delete process.env.AIXEL_LIBRARY
delete process.env.AIXEL_OPEN
delete process.env.AIXEL_OPEN_HANDOFF
// W57a: every app a check starts (env spreads process.env) opens quietly and never takes the person's focus.
process.env.QUIET_WINDOW = '1'

// Electron window check (tests/e2e). Build first: npm run build.
export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 120_000,
  workers: 5,
  reporter: 'list'
})
