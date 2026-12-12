import { defineConfig } from 'vitest/config'
import { useTestPython } from './tests/testPython'

useTestPython()

export default defineConfig({
  test: {
    include: ['tests/unit/**/*.test.ts'],
    globalSetup: './tests/fixtures/baselineSetup.ts'
  }
})
