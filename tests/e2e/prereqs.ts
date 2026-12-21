import { test } from '@playwright/test'
import { prereqState, skipReason, type PrereqName } from '../testPrereqs'

/**
 * Declares what this screen-check file needs, at its top level (see testPrereqs). Playwright's main process reads every
 * file before filtering by name, so a missing prerequisite stops the run there only through tests/prereqReporter.ts,
 * which sees the checks actually chosen. Workers check again in case a prerequisite disappeared after collection.
 */
export function requirePrereqs<N extends PrereqName>(...names: N[]): Record<N, string | undefined> {
  const { values, skipped, blocking } = prereqState(names)
  if (blocking && process.env.TEST_WORKER_INDEX !== undefined) throw new Error(blocking)
  test.skip(skipped.length > 0, skipReason(skipped))
  return values
}
