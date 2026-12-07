import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { blankImage, encodePng, setPixel } from '../../src/core/png'

const DARK = '#14121a'
const RED = '#c0602e'

// 2026-12-08: after many real runs the app did not quit (app.close, SIGTERM). The hung app's main thread sat in
// Electron's modal error box for an uncaught main-process error, opened from inside an fs.stat callback. Here: two
// assets, fake Codex and Claude runs (accepted and canceled), the editor, one uncaught error thrown the same way,
// then quitting must finish and the error must be in the log instead of a box.
test('the app quits after many runs on two assets', async () => {
  test.setTimeout(240_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-quit-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const image = blankImage(24, 16)
    for (let i = 4; i < 12; i++) setPixel(image, i, 8, DARK)
    setPixel(image, 12, 8, RED)
    const png = join(temp, '그림.png')
    await writeFile(png, encodePng(image))
    await importPicture(lib, png, { name: '첫째' })
    await importPicture(lib, png, { name: '둘째' })

    // Stand-in `codex` and `claude` on PATH: the fake CLI with the plan file of the moment.
    const bin = join(temp, 'bin')
    const plan = join(temp, 'plan.json')
    await mkdir(bin)
    for (const name of ['codex', 'claude']) {
      const file = join(bin, name)
      await writeFile(file, `#!/bin/sh\nFAKE_PLAN="$(cat '${plan}')" exec node '${resolve('tests/fixtures/fake-cli.mjs')}' "$@"\n`)
      await chmod(file, 0o755)
    }
    const setPlan = (before: string, after: string, waitAfterFirstMs = 0) =>
      writeFile(plan, JSON.stringify({ edits: [[{ x: 5, y: 8, before, after }], [{ x: 6, y: 8, before: DARK, after: DARK }]], waitAfterFirstMs }))

    const app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'userdata')}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` }
    })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })

    const request = async (p: Page, tool: 'codex' | 'claude', reason: string): Promise<void> => {
      await p.locator('.run-choice .run-pick select').first().selectOption(tool)
      await p.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill(reason)
      await p.getByRole('button', { name: '다시 요청' }).click()
    }
    const accept = async (p: Page): Promise<void> => {
      await expect(p.getByRole('button', { name: '받아들이기' })).toBeEnabled({ timeout: 30_000 })
      await p.getByRole('button', { name: '받아들이기' }).click()
      await expect(p.getByRole('button', { name: '받아들이기' })).toHaveCount(0)
      await p.waitForTimeout(500)
    }

    for (const name of ['첫째', '둘째']) {
      await page.getByRole('button', { name, exact: true }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('04 손질')
      await setPlan(DARK, RED)
      await request(page, 'codex', '한 칸 바꿔 주세요')
      await accept(page)
      await setPlan(RED, DARK)
      await request(page, 'claude', '되돌려 주세요')
      await accept(page)
      // Canceled while it waits after its first edit.
      await setPlan(DARK, RED, 20_000)
      await request(page, 'codex', '다시 한 번')
      await page.getByRole('button', { name: '실행 취소' }).click({ timeout: 30_000 })
      await expect(page.locator('.stage-message')).toContainText('취소했습니다', { timeout: 30_000 })
      await page.getByRole('button', { name: '직접 고치기' }).click()
      await expect(page.locator('h1')).toContainText('04 손질 · 손질 화면')
      await page.getByRole('button', { name: '단계 화면에서 확인' }).click()
      await page.getByRole('button', { name: '라이브러리' }).click()
    }

    const logs = await app.evaluate(({ app: a }) => {
      const fs = process.mainModule?.require('node:fs') as typeof import('node:fs')
      fs.stat(`${a.getPath('temp')}/aixel-no-such-file`, () => {
        throw new Error('시험용 오류: 닫기를 막으면 안 됨')
      })
      return `${a.getPath('userData')}/logs`
    })
    await expect.poll(() => readFile(join(logs, 'main-errors.log'), 'utf8').catch(() => ''), { timeout: 5_000 }).toContain('시험용 오류')

    const pid = app.process().pid
    const closed = await Promise.race([app.close().then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 30_000))])
    if (!closed && pid) process.kill(pid, 'SIGKILL')
    expect(closed, '앱이 30초 안에 닫혀야 합니다').toBe(true)
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
