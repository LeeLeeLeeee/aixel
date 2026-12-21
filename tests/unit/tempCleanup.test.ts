import { stat } from 'node:fs/promises'
import { expect, test } from 'vitest'
import { cleanTempDirs, finishBeforeTempCleanup, tempDir } from './helpers'

test('늦게 끝난 정리가 다음 시험의 사본을 지우지 않는다', async () => {
  const first = await tempDir()
  let release = () => {}
  const gate = new Promise<void>((resolve) => { release = resolve })
  let late = ''
  const pending = finishBeforeTempCleanup(async () => {
    await gate
    late = await tempDir()
  })()
  const cleaning = cleanTempDirs()

  // A timed-out hook keeps running after Vitest starts the next test.
  let second: string
  try {
    second = await tempDir()
  } finally {
    release()
    await Promise.all([pending, cleaning])
  }
  await expect(stat(first)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(stat(late)).rejects.toMatchObject({ code: 'ENOENT' })
  expect((await stat(second)).isDirectory()).toBe(true)
})
