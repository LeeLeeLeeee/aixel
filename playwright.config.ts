import { defineConfig } from '@playwright/test'
import { join } from 'node:path'
import { useTestPython } from './tests/testPython'
import { startTestRun } from './tests/testRun'

useTestPython({ optional: true })
// Keep Electron launches on the user data and libraries each test sets up.
delete process.env.AIXEL_USER_DATA
delete process.env.AIXEL_LIBRARY
delete process.env.AIXEL_OPEN
delete process.env.AIXEL_OPEN_HANDOFF
// W57a: every app a check starts (env spreads process.env) opens quietly and never takes the person's focus.
process.env.QUIET_WINDOW = '1'
// Each run keeps its own pictures (test-results/<run> and every capture folder's <run>).
const run = startTestRun()

// Electron window check (tests/e2e). Build first: npm run build.
export default defineConfig({
  testDir: 'tests/e2e',
  outputDir: join('test-results', run),
  timeout: 120_000,
  workers: 5,
  // prereqReporter stops the run before it starts when a chosen check's prerequisite is missing (tests/testPrereqs.ts).
  reporter: [['list'], ['./tests/prereqReporter.ts']]
})
