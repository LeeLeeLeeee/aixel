// W90 토리 가 묶음: 시안 지우개(①), 지금 기준으로 새로 만들기(②), 라이브러리 시안에서 시작(③), 시안 다시 요청 줄(④),
// 밀어 보기 맞춤(⑤).
import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { libraryPaths, listAssetIds, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { decodePng } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter, pickCandidate } from '../../src/core/stages'
import { readCandidates } from '../../src/core/stages/state'
import { openNewAsset } from './newAsset'
import { waitForTaskScreen } from './stageScreen'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { button, DESIGN_PICTURES, launchTaskApp, openPage, pythonPath, workDir } from './w74Tasks'
import { backToLibrary, lnFixture } from './w74LnFixture'
import { openStage } from './w82Tabs'

const next = (page: Page) => page.locator('.ws-next')
const design = (page: Page) => page.locator('[data-workspace-design]')
const choose = (page: Page, number = 1) => page.locator('.dw-candidates').getByRole('button', { name: `시안 ${number}`, exact: true }).click()

async function profile(lib: Library, version: number, referenceHeight: number): Promise<void> {
  await writeFile(join(libraryPaths.profiles(lib.root), 'g.json'), JSON.stringify({
    schemaVersion: 1, gameId: 'g', version, view: 'side', camera: 'side', tileSize: null, palette: null,
    style: null, referenceHeight, characters: [], items: []
  }))
}

async function assetsNamed(lib: Library, name: string) {
  const assets = await Promise.all((await listAssetIds(lib)).map((id) => openAsset(lib, id)))
  return assets.filter(({ meta }) => meta.name === name)
}

test('시안 지우개로 새 시안을 더하고, 다시 요청 줄 이름표가 세 크기에서 줄 안에 있고, 밀어 보기가 같은 자리를 맞춘다', async () => {
  test.skip(!pythonPath, '픽셀화 스크립트에 Python 필요')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('W90 가')
  try {
    const { root } = fixture.library
    const { asset } = await createCharacter(root, { name: '돌쥐', request: '등불 든 돌쥐', gameId: null, partRig: 'biped', mannequin: false })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const [source] = await appendDesignCandidates(target, [{ bytes: await readFile(join(DESIGN_PICTURES, 'cand1.png')) }])
    const ai = await prepareFakeAi(workDir(fixture))
    const app = await launchTaskApp(fixture.userData, root, ai.env)
    try {
      const page = await openPage(app, 1440, 960)
      await button(page, '돌쥐').click()
      await expect(design(page)).toBeVisible()
      await choose(page)

      // ① 지우개: 원본은 그대로, 지운 그림은 시안 2로.
      await button(page, '지우개').click()
      const canvas = page.getByLabel('시안 1 지우개')
      await expect(canvas).toBeVisible()
      await expect(next(page)).toHaveText('새 시안으로 저장')
      await expect(next(page)).toBeDisabled()
      const box = (await canvas.boundingBox())!
      for (const y of [0.45, 0.55]) {
        await page.mouse.move(box.x + box.width * 0.1, box.y + box.height * y)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width * 0.9, box.y + box.height * y, { steps: 12 })
        await page.mouse.up()
      }
      await expect(button(page, '되돌리기')).toBeEnabled()
      await button(page, '되돌리기').click()
      await expect(button(page, '되돌리기')).toBeDisabled()
      await expect(next(page)).toBeEnabled()
      await next(page).click()
      await expect(page.locator('.dw-candidates').getByRole('button', { name: '시안 2', exact: true })).toBeVisible()
      const [kept, erased] = await readCandidates(asset)
      expect(kept.blob).toBe(source.blob)
      expect(erased).toMatchObject({ tool: 'human', fromCandidate: source.id, note: '시안 1에서 지움', width: source.width, height: source.height })
      const before = decodePng(await asset.blobs.get({ hash: kept.blob, ext: 'png' }))
      const after = decodePng(await asset.blobs.get({ hash: erased.blob, ext: 'png' }))
      let cleared = 0
      let changed = 0
      for (let i = 0; i < before.data.length; i += 4) {
        if (after.data[i + 3] === 0) {
          if (before.data[i + 3] !== 0) cleared++
        } else if (after.data[i] !== before.data[i] || after.data[i + 1] !== before.data[i + 1] || after.data[i + 2] !== before.data[i + 2] || after.data[i + 3] !== before.data[i + 3]) changed++
      }
      expect(cleared).toBeGreaterThan(0)
      // Cells not erased keep their exact bytes.
      expect(changed).toBe(0)

      // ④ 다시 요청 줄: 이름표와 칸이 줄 안에, 이름표를 가리키면 이름표가 잡힌다.
      await button(page, '시안 다시 요청').click()
      for (const [width, height] of [[1440, 960], [1728, 1117], [1920, 1080]]) {
        await page.setViewportSize({ width, height })
        const bar = (await page.locator('.ws-bar').boundingBox())!
        const picks = page.locator('.ws-bar .run-pick')
        await expect(picks).toHaveCount(3)
        for (let i = 0; i < 3; i++) {
          const label = (await picks.nth(i).locator('.hint').boundingBox())!
          const field = (await picks.nth(i).locator('select, input').boundingBox())!
          expect(label.y, `${width} 이름표 ${i}`).toBeGreaterThanOrEqual(bar.y)
          expect(field.y + field.height, `${width} 칸 ${i}`).toBeLessThanOrEqual(bar.y + bar.height)
          const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.run-pick') !== null,
            { x: label.x + label.width / 2, y: label.y + 2 })
          expect(hit, `${width} 이름표 ${i} 윗부분`).toBe(true)
        }
      }
      await page.setViewportSize({ width: 1440, height: 960 })

      // ⑤ 밀어 보기: 원본의 몸 상자가 결과의 몸 상자와 같은 자리에 온다.
      await choose(page)
      await openStage(page, '픽셀화')
      await ai.setPlan({ style: { pixelize: {} } })
      await expect(next(page)).toHaveText('픽셀화 요청')
      await next(page).click()
      await expect(next(page)).toHaveText('받기 · 픽셀 손질로', { timeout: 60_000 })
      await expect(page.getByLabel('비교 방식')).toHaveValue('밀어 보기')
      const fitBox = page.locator('.dw-fit[data-aligned]')
      await expect(fitBox).toBeVisible()
      const read = await page.evaluate((value) => window.aixelDesignRedraw.read(value), target)
      if (!read.ok) throw new Error(read.error)
      const last = read.view.candidates[source.id]?.pixelization.last
      if (last?.state !== 'ready' || !last.fit) throw new Error('맞출 변환이 없는 픽셀화 결과입니다.')
      const { fit } = last
      const sourceImg = (await fitBox.getByRole('img', { name: '요청 당시 원본' }).boundingBox())!
      const result = (await fitBox.boundingBox())!
      const s = sourceImg.width / fit.sourceSize.width
      const r = result.width / fit.resultSize.width
      for (const [a, b] of [
        [sourceImg.x + fit.source.x * s, result.x + fit.result.x * r],
        [sourceImg.y + fit.source.y * s, result.y + fit.result.y * r],
        [sourceImg.x + (fit.source.x + fit.source.width) * s, result.x + (fit.result.x + fit.result.width) * r],
        [sourceImg.y + (fit.source.y + fit.source.height) * (sourceImg.height / fit.sourceSize.height), result.y + (fit.result.y + fit.result.height) * r]
      ]) expect(Math.abs(a - b)).toBeLessThan(2)
      await expect(page.getByRole('slider', { name: '밀기' })).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await fixture.dispose()
  }
})

test('프로필이 바뀐 캐릭터를 지금 기준으로 새로 만들고, 확정 안 한 라이브러리 시안으로 새 에셋을 시작한다', async () => {
  test.setTimeout(120_000)
  const fixture = await lnFixture('W90 가 시작')
  try {
    const lib = fixture.library
    await profile(lib, 4, 48)
    const { asset: old } = await createCharacter(lib.root, { name: '토리', request: '도토리 머리 아이', gameId: 'g' })
    const target = { root: lib.root, assetId: old.meta.assetId, stageId: '01-design' }
    const designs = await Promise.all(['cand1.png', 'cand2.png'].map((name) => readFile(join(DESIGN_PICTURES, name))))
    const [first, second] = await appendDesignCandidates(target, designs.map((bytes) => ({ bytes, tool: 'codex' })))
    await pickCandidate(target, second.id)
    await profile(lib, 5, 40)
    await fixture.run(async (page) => {
      const row = page.locator('.asset-row').filter({ hasText: '토리' })
      await expect(row).toContainText('4판에서 5판으로 바뀜')
      await row.getByRole('button', { name: '지금 기준으로 새로 만들기' }).click()
      await expect(page.getByText(/시안 2에서 5판 기준 새 에셋을 만들었습니다/)).toBeVisible({ timeout: 20_000 })
      const tori = await assetsNamed(lib, '토리')
      expect(tori).toHaveLength(2)
      const made = tori.find(({ meta }) => meta.assetId !== old.meta.assetId)!
      expect(made.meta.profile).toEqual({ gameId: 'g', version: 5 })
      const [copied] = await readCandidates(made)
      expect(copied.blob).toBe(second.blob)
      expect((await new StageStore(made, '01-design').readDraft()).origin?.candidateId).toBe(copied.id)
      const again = await openAsset(lib, old.meta.assetId)
      expect(again.meta.profile).toEqual({ gameId: 'g', version: 4 })

      await backToLibrary(page)
      await openNewAsset(page)
      await page.locator('#new-name').fill('토리 사본')
      await page.locator('#new-design-source').selectOption({ label: '토리 · 4판 기준 · 시안 1' })
      await expect(page.getByAltText('시작 그림 · 토리 · 4판 기준 · 시안 1')).toBeVisible()
      await button(page, /^에셋 만들기/).click()
      await waitForTaskScreen(page, '디자인 고르기')
      const [copy] = await assetsNamed(lib, '토리 사본')
      expect(await readCandidates(copy)).toMatchObject([{ tool: 'asset', blob: first.blob, note: '「토리」 시안 1' }])
      expect(await fixture.calls()).toHaveLength(0)
    })
  } finally {
    await fixture.dispose()
  }
})
