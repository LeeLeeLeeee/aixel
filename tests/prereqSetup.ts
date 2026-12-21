import type { TestProject } from 'vitest/node'
import { checkPrereqsOf } from './testPrereqs'

/** Before any unit check runs: what the chosen test files need, all at once (see testPrereqs). */
export default function setup(project: TestProject): void {
  try {
    checkPrereqsOf(project.vitest.state.getPaths())
  } catch (error) {
    // Vitest fails to source-map a global setup's stack and prints that failure instead; the message is the point.
    const message = (error as Error).message
    throw Object.assign(new Error(message), { stack: message })
  }
}
