import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { actLibraryDoc, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import { seedPartsPick } from '../fixtures/partsPick'
import { quarterBiped } from '../fixtures/quarterBiped'
import { toStageScreen } from './stageScreen'

const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

test('동작 실행 전 상태와 자세 검토가 멈춘 방향의 복구', async () => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-review-pick-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '동작 만들기 시험')
    const { assetId } = await quarterBiped(lib, pythonPath!, { ne: false })
    const motionId = await startMotion(lib, 'humanoid-walk')
    await actLibraryDoc(lib, 'motion', motionId, { type: 'confirm', hash: (await openLibraryDoc(lib, 'motion', motionId)).hash })
    const reason = '3번 컷의 다리가 겹쳐 걷기로 읽기 어렵습니다.'
    const bin = join(temp, 'bin')
    const userData = join(temp, 'user')
    await mkdir(bin)
    await mkdir(userData)
    const reply = JSON.stringify({ message: JSON.stringify({ ok: false, note: reason }) })
    await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_PLAN='${reply}' exec node "${resolve('tests/fixtures/fake-cli.mjs')}" "$@"\n`, { mode: 0o755 })
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ workspaceOptOut: true, pythonPath, agyDraw: false }))
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${userData}`],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      const picker = page.getByRole('region', { name: '기본 동작으로 만들기' })
      const openPicker = async (): Promise<void> => {
        await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
        await toStageScreen(page)
        await page.getByRole('button', { name: '동작', exact: true }).first().click()
        await picker.getByRole('listbox', { name: '고를 동작' }).getByRole('option', { name: /^걷기/ }).click()
      }
      await openPicker()
      const status = picker.locator('#pick-build-why')
      const build = picker.getByRole('button', { name: '이 캐릭터에 만들기' })
      await expect(build).toBeEnabled()
      await expect(status).toHaveText('만들기 전')
      await expect(picker.locator('.pick-job')).toHaveCount(0)

      // Existing jobs that move parts can stop at the local pose review.
      await seedPartsPick({ root: lib.root, assetId }, { name: '걷기', motion: { kind: 'library', id: motionId, version: 1 } },
        { resourceRoot: process.cwd(), pythonPath })
      await page.reload()
      await openPicker()
      await build.click()
      await expect(picker.locator('.pick-stop')).toContainText(reason, { timeout: 30_000 })
      await expect(status).toContainText('아래 방향 열기 → 그래도 만들기')
      const direction = picker.getByRole('button', { name: / · 멈춤$/ })
      const directionRow = direction.locator('..')
      await expect(directionRow).toContainText('이 방향 열기 → 그래도 만들기')
      await expect(directionRow).not.toContainText('컷 계획 고치기')
      await direction.click()
      const rejected = page.getByRole('group', { name: '자세 검토 거절' })
      await expect(rejected.getByRole('button', { name: '컷 계획 고치기' })).toHaveCount(0)
      const plan = page.locator('form[data-todo="plan"]')
      const firstCut = plan.getByRole('row').nth(1)
      await expect(firstCut.getByRole('cell', { name: '왼발 닿음', exact: true })).toBeVisible()
      await expect(firstCut.getByRole('cell', { name: '120ms', exact: true })).toBeVisible()
      await expect(rejected.getByRole('button', { name: '그래도 만들기' })).toBeEnabled()
      await rejected.getByRole('button', { name: '그래도 만들기' }).click()
      await expect(page.getByRole('list', { name: '자세 검토를 넘긴 기록' })).toContainText(reason, { timeout: 60_000 })
      await expect(page.locator('.motion-cleanup-count')).toHaveCount(6)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
