import { defineConfig } from 'vitest/config'
import { useTestPython } from './tests/testPython'
import { startTestRun } from './tests/testRun'

// Python is a prerequisite like the others: files that use it declare it (tests/testPrereqs.ts).
useTestPython({ optional: true })
startTestRun()

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    globalSetup: ['tests/prereqSetup.ts'],
    runner: './tests/prereqRunner.ts'
  }
})
