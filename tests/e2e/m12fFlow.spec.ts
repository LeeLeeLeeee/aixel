import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { createLibrary, libraryPaths, openLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { findMotions, readRigMotionChecks, recordRigMotionChecks } from '../../src/core/stages/motions'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { seedPartsPick } from '../fixtures/partsPick'
import { quarterBiped } from '../fixtures/quarterBiped'

const pythonPath = process.env.AIXEL_TEST_PYTHON
test.skip(!pythonPath, 'AIXEL_TEST_PYTHON needs Pillow and NumPy')

test('M12f 늦게 더한 세 방향을 짓고 그림 지적을 남겨 네 방향을 보낸다', async () => {
  test.setTimeout(1_200_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m12f-'))
  try {
    const bin = join(temp, 'bin')
    await mkdir(bin)
    const fake = resolve('tests/fixtures/fake-cli.mjs')
    const pose = JSON.stringify({ message: JSON.stringify({ ok: true, note: '걷기로 읽힙니다.' }) })
    const look = JSON.stringify({ message: JSON.stringify({ requested: true, natural: true, summary: '요청대로 보입니다.', issues: [] }) })
    await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_PLAN='${pose}' exec node "${fake}" "$@"\n`)
    await writeFile(join(bin, 'claude'), `#!/bin/sh\nFAKE_PLAN='${look}' exec node "${fake}" "$@"\n`)
    await Promise.all(['codex', 'claude'].map((name) => chmod(join(bin, name), 0o755)))
    const created = await createLibrary(join(temp, 'lib'), 'M12f 시험')
    const made = await quarterBiped(created, pythonPath!, { late: true })
    const lib = await openLibrary(created.root)
    const template = templateById('humanoid-walk')!
    const doc = templateMotion(template, defaultValues(template), basisOf(made.fit))
    await seedPartsPick({ root: lib.root, assetId: made.assetId }, { name: '걷기', motion: { kind: 'template', doc } },
      { resourceRoot: process.cwd(), pythonPath })
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath, agyDraw: false }))
    const launch = async () => {
      const env = { ...process.env }
      delete env.CLAUDE_CONFIG_DIR
      const app = await electron.launch({
        args: ['.', `--user-data-dir=${userData}`],
        env: { ...env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` }
      })
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      await page.getByRole('button', { name: '쿼터 두발', exact: true }).click()
      await page.getByRole('button', { name: '동작', exact: true }).first().click()
      return { app, page, picker: page.getByRole('region', { name: '기본 동작으로 만들기' }) }
    }
    const reviewAndConfirm = async (page: Page) => {
      const card = page.locator('.motion-card').filter({ has: page.getByRole('heading', { name: '그림 검토', exact: true }) })
      const override = card.getByRole('button', { name: '지적 남긴 채 확정', exact: true })
      const position = async () => {
        const outer = (await card.boundingBox())!
        const inner = (await override.boundingBox())!
        return [Math.round(inner.x - outer.x), Math.round(inner.y - outer.y), Math.round(inner.width), Math.round(inner.height)]
      }
      await expect(override).toBeDisabled()
      const before = await position()
      await card.getByRole('button', { name: /에게 검토 요청/ }).click()
      await expect(card.locator('.motion-review')).toContainText('요청대로 보입니다', { timeout: 120_000 })
      expect(await position()).toEqual(before)
      await expect(override).toBeEnabled()
      const countText = await card.locator('.motion-issue-confirm span').textContent()
      expect(countText).toMatch(/그림 검사 지적 [1-9]\d*건/)
      await override.click()
      await expect(override).toBeDisabled()
      expect(await position()).toEqual(before)
      await expect(page.getByRole('region', { name: '할 일' })).toContainText(/1판에 그림 검사 지적 \d+건을 남긴 채 확정했습니다/)
    }
    let { app, page, picker } = await launch()
    try {
      await picker.getByLabel('만들 동작 이름', { exact: true }).fill('걷기')
      await picker.getByRole('button', { name: '이 캐릭터에 짓기', exact: true }).click()
      let job = picker.locator('.pick-job', { hasText: '걷기' })
      await expect(job).toContainText('모든 방향 지음', { timeout: 600_000 })
      const tested = (await findMotions(await openAsset(lib, made.assetId))).find(({ settings }) => settings.request.name === '걷기')!
      const testedDraft = (await tested.stage.readDraft()).document
      await job.getByRole('button', { name: '기준 방향 · 지음' }).click()
      const checkCard = page.locator('.motion-card').filter({ has: page.getByRole('heading', { name: '그림 검토', exact: true }) })
      await checkCard.getByRole('button', { name: /에게 검토 요청/ }).click()
      await expect(checkCard.locator('.motion-review')).toContainText('요청대로 보입니다', { timeout: 120_000 })
      await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '동작 더 짓기', exact: true }).click()
      const savedChecks = await readRigMotionChecks(tested.stage, testedDraft, tested.settings.source) ?? []
      const drawnGround = { text: '3번: 가장 낮은 칸이 58행 (바닥 59행)', rule: 'ground', check: 'drawn' } as const
      await recordRigMotionChecks(tested.stage, testedDraft, tested.settings.source, [
        ...savedChecks, drawnGround, { text: '3번 계획 바닥 지적', rule: 'ground', check: 'plan' }
      ])
      await job.getByRole('button', { name: '기준 방향 · 지음' }).click()
      // 2판 2-4: each list says whether it stops confirming; a rule is one row, its items open under it.
      await expect(checkCard.getByLabel(/^그림 검사 · /).locator('summary', { hasText: '가장 낮은 칸이 58행 (바닥 59행)' })).toBeVisible()
      await expect(checkCard.getByLabel(/^계획 검사 · 확정을 막음/).locator('summary', { hasText: '3번 계획 바닥 지적' })).toBeVisible()
      await expect(checkCard.getByRole('button', { name: '지적 남긴 채 확정', exact: true })).toBeDisabled()
      await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '동작 더 짓기', exact: true }).click()
      await recordRigMotionChecks(tested.stage, testedDraft, tested.settings.source, [...savedChecks, drawnGround])
      await job.getByRole('button', { name: '기준 방향 · 지음' }).click()
      const baseOverride = checkCard.getByRole('button', { name: '지적 남긴 채 확정', exact: true })
      await expect(baseOverride).toBeEnabled()
      await baseOverride.click()
      await expect(baseOverride).toBeDisabled()
      await expect.poll(async () => (await tested.stage.latestVersion())?.version ?? null).toBe(1)
      const beforeAsset = await openAsset(lib, made.assetId)
      const before = (await findMotions(beforeAsset)).find(({ settings }) => settings.request.name === '걷기')!
      const baseHash = (await before.stage.latestVersion())!.documentHash
      await app.close()

      await made.addLateDirections()
      ;({ app, page, picker } = await launch())
      job = picker.locator('.pick-job', { hasText: '걷기' })
      await expect(job).toContainText('남은 방향 있음')
      await job.getByRole('button', { name: '이어서 짓기' }).click()
      await expect(job).toContainText('모든 방향 지음', { timeout: 600_000 })
      await expect(job.getByRole('button', { name: /· 지음/ })).toHaveText([
        '기준 방향 · 지음', '오른쪽 위 · 지음', '왼쪽 아래 · 지음', '왼쪽 위 · 지음'
      ])
      for (const label of ['오른쪽 위', '왼쪽 아래', '왼쪽 위']) {
        await job.getByRole('button', { name: `${label} · 지음` }).click()
        await reviewAndConfirm(page)
        await page.getByRole('navigation', { name: '동작 목록' }).getByRole('button', { name: '동작 더 짓기', exact: true }).click()
      }
      await job.getByRole('button', { name: '기준 방향 · 지음' }).click()
      await page.getByRole('button', { name: '단계 화면으로 가기', exact: true }).click()
      await page.locator('.strip-box[title="부위"]').click()
      await page.getByRole('button', { name: '게임에 보내기', exact: true }).click()
      const exportPath = libraryPaths.export(lib.root, made.assetId)
      await expect.poll(async () => readFile(join(exportPath, 'asset.json'), 'utf8').catch(() => ''), { timeout: 120_000 }).not.toBe('')
      const bundle = JSON.parse(await readFile(join(exportPath, 'asset.json'), 'utf8')) as { motions: Record<string, { of?: string; dir?: string; frameCount: number }> }
      expect(bundle.motions['걷기'].frameCount).toBe(6)
      for (const dir of ['ne', 'sw', 'nw']) expect(bundle.motions[`걷기-${dir}`]).toMatchObject({ of: '걷기', dir, frameCount: 6 })
      const all = (await findMotions(await openAsset(lib, made.assetId))).filter(({ settings }) => settings.model)
      expect(all).toHaveLength(4)
      expect((await before.stage.latestVersion())!.documentHash).toBe(baseHash)
      for (const { stage, settings } of all) {
        expect(settings.model).toMatchObject({ motionId: before.settings.model!.motionId, version: before.settings.model!.version })
        expect((await stage.latestVersion())!.pictureIssueOverride?.count).toBeGreaterThan(0)
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
