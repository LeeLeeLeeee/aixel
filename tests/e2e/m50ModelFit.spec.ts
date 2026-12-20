import { _electron as electron, expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { prepareFakeAi, writeTestSettings } from './taskFixture'
import { openStage } from './w82Tabs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { decodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { versionRef } from '../../src/core/stages/state'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'

const FIXTURES = join(__dirname, '..', 'fixtures', 'm50')

/**
 * M50: a character whose 모형 the old 자동 맞춤 confirmed (따라 하기 1 고블린: 차렷, the far leg hidden behind the near
 * one). It opens as it was; 「할 일」 says the confirmed model does not fit, the 모형 stage offers 「AI로 모형 맞추기」 as
 * its one orange button with confirming blocked, and that button first puts the model back in its 그리기 자세.
 */
test('R01b · M50 옛 자동 맞춤 모형: 할 일, AI로 모형 맞추기, 그리기 자세에서 다시, 확정 판은 그대로', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m50-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), 'M50 시험')
    const { asset } = await createCharacter(lib.root, { name: '고블린', request: '횃불 든 고블린', gameId: null, partRig: 'biped', mannequin: true })
    const png = await readFile(join(FIXTURES, 'goblin-touch.png'))
    const image = decodePng(png)
    const colors = new Set<string>()
    for (let i = 0; i < image.data.length; i += 4) {
      if (image.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => image.data[i + c].toString(16).padStart(2, '0')).join('')}`)
    }
    const touchDoc = pixelDocument(image.width, image.height, [...colors], await asset.blobs.put(png, 'png'))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(touchDoc, 'human', { inputs: [], startedFrom: null })
    const touchV1 = await touch.commitVersion('human')
    const fit = JSON.parse(await readFile(join(FIXTURES, 'goblin-fit.json'), 'utf8')) as MannequinFit
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    const layer = { id: 'mannequin', name: '모형', visible: true, kind: 'rig-part' as const, parts: [], shapes: [], frames: {}, mannequin: fit }
    await model.createDraft({ ...touchDoc, layers: [...touchDoc.layers, layer] }, 'tool:stage', { inputs: [versionRef(asset, touchV1)], startedFrom: null })
    await model.commitVersion('human')
    const versionFile = join(asset.dir, 'stages', MANNEQUIN_STAGE, 'versions', 'v1.json')
    const sha = async () => createHash('sha256').update(await readFile(versionFile)).digest('hex')
    const before = await sha()

    const ai = await prepareFakeAi(temp)
    await ai.setPlan({ modelPose: { values: { 'leg_l_up.raise': { before: 10, after: 11 } }, reason: '그리기 자세에서 왼다리 보정' } })
    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'electron')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, ...ai.env } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('고블린').click()
      await openStage(page, /^손질$/)
      await expect(page.locator('[data-workspace-touch]')).toBeVisible()
      await button('보기').click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
      await expect(page.locator('.stage-title h1')).toHaveText('손질')
      await page.locator('.strip-box[title="모형"]').click()
      await expect(page.locator('.stage-title h1')).toHaveText('모형')
      // 할 일: the confirmed model fails the new leg check.
      await expect(page.getByRole('region', { name: '할 일' })).toContainText('확정한 모형이 그림과 어긋납니다: 왼다리가 오른다리 뒤에 숨어 안 보입니다')
      await expect(page.getByText('모형을 그림에 맞출 차례')).toBeVisible()
      const fitButton = button('AI로 모형 맞추기')
      await expect(fitButton).toHaveClass(/btn-primary/)
      await expect(page.locator('.btn-primary:visible')).toHaveCount(1)
      expect(await sha()).toBe(before)

      // The button first puts the model in its 그리기 자세 again; for this picture that fits, so nothing is sent.
      await fitButton.click()
      await expect(page.getByText('다리 맞음')).toBeVisible()
      await expect(page.getByText('모형을 그림에 맞출 차례')).toHaveCount(0)
      const draft = mannequinLayer((await new StageStore<PixelDocument>(await openAsset(lib, asset.meta.assetId), MANNEQUIN_STAGE).readDraft()).document)!.layer.mannequin
      expect(draft.rest['leg_l_up.raise']).toBe(10)
      expect(draft.rest['leg_r_up.raise']).toBe(-10)
      expect([draft.body, draft.joints, draft.view]).toEqual([fit.body, fit.joints, fit.view])
      expect((await new StageStore<PixelDocument>(await openAsset(lib, asset.meta.assetId), MANNEQUIN_STAGE).readDraft()).history.done).toHaveLength(1)
      // The confirmed version stays byte for byte; confirming the new draft is the person's choice.
      expect(await sha()).toBe(before)
      await expect(button('2판으로 확정')).toBeEnabled()

      await page.getByLabel('맞출 곳').fill('그리기 자세에서 왼다리를 조금 올려 주세요')
      await button('AI에게 보내기').click()
      await expect(button('받기')).toBeVisible({ timeout: 60_000 })
      expect(mannequinLayer((await model.readDraft()).document)?.layer.mannequin.rest['leg_l_up.raise']).toBe(10)
      await button('받기').click()
      await expect.poll(async () => mannequinLayer((await model.readDraft()).document)?.layer.mannequin.rest['leg_l_up.raise']).toBe(11)
      expect((await model.readDraft()).origin?.inputs).toContainEqual(versionRef(asset, touchV1))
      expect(await sha()).toBe(before)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
