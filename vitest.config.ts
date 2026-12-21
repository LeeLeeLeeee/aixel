import { defineConfig } from 'vitest/config'
import { useTestPython } from './tests/testPython'
import { startTestRun } from './tests/testRun'

useTestPython()
startTestRun()

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    globalSetup: ['tests/prereqSetup.ts']
  }
})
