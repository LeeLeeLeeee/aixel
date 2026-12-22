import type { Page } from '@playwright/test'

/**
 * Installs the fake clock and stops it, so that only `page.clock.runFor` moves time. An installed clock that is not
 * stopped also runs with the real one: on a busy machine a playback is then further on than the test asked for.
 * `page.clock.resume()` lets it run again.
 */
export async function pauseClock(page: Page): Promise<void> {
  const now = Date.now()
  await page.clock.install({ time: now })
  await page.clock.pauseAt(now + 60_000)
}
