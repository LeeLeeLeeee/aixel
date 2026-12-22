import { expect, test, type Page } from '@playwright/test'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { libraryPaths, listAssetIds } from '../../src/core/library'
import { PICTURE_SET_STAGE } from '../../src/core/methods/pictureSet'
import { StageStore } from '../../src/core/stage'
import { createPalette } from '../../src/core/palette'
import { appendDesignCandidates, createCharacter } from '../../src/core/stages'
import { readCandidates } from '../../src/core/stages/state'
import { createStyleDraft, publishStyleDraft, putStyleImages } from '../../src/core/styles'
import { waitForTaskScreen } from './stageScreen'
import { backToLibrary, button, chooseFile, lnFixture } from './w74LnFixture'
import { openPart, openStart, pickMethod, pickOtherBody } from './newAsset'

const shot = (page: Page, name: string) => {
  const file = '01-' + name + '.png'
  const dir = process.env.W97_WALK_SHOTS
  return page.screenshot({ path: dir ? join(dir, file) : test.info().outputPath(file), scale: 'css', animations: 'disabled' })
}

test('W97 01 토리의 새 에셋 시작', async () => {
  test.setTimeout(150_000)
  const fixture = await lnFixture('W97 01 새 에셋')
  try {
    const lib = fixture.library
    const drawing = resolve('tests/fixtures/m2-design/cand1.png')
    const bytes = await readFile(drawing)
    const palette = await createPalette(lib, '등불 팔레트')
    const draft = await createStyleDraft(lib)
    const style = await publishStyleDraft(lib, draft.draftId, {
      name: '등불 마을', description: '선이 뚜렷한 마을 캐릭터.',
      representativeImages: await putStyleImages(lib, draft, [{ bytes, name: '마을의 주민' }]),
      paletteRef: { paletteId: palette.paletteId, version: palette.version },
      pixelization: { outline: { mode: 'keep' }, dithering: 'off', edgeMidtones: false }
    }, draft.revision)
    await writeFile(join(libraryPaths.profiles(lib.root), 'quarter.json'), JSON.stringify({
      schemaVersion: 1, gameId: 'quarter', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48,
      tileSize: null, palette: null, styleRef: { styleId: style.styleId, version: style.version }, characters: [], items: []
    }))
    const { asset } = await createCharacter(lib.root, {
      name: '등불지기 밑그림', request: '등불을 든 경비병', gameId: 'quarter', partRig: 'biped', mannequin: true, directionSet: 'quarter'
    })
    const [original] = await appendDesignCandidates({ root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, [{ bytes, tool: 'codex' }])

    await fixture.ai.setPlan({ sketch: [{
      png: resolve('tests/fixtures/body-sketch/run1.png'), json: resolve('tests/fixtures/body-sketch/run1.json')
    }] })
    await fixture.run(async (page, app) => {
      const control = (name: string | RegExp) => button(page, name)
      const make = control(/^(에셋 만들기|시안 요청 · AI)$/)
      const name = page.getByRole('textbox', { name: /^이름/ })
      const request = page.getByLabel('요청 글', { exact: true })
      const directions = page.getByLabel('방향 세트', { exact: true })
      await test.step('「라이브러리」 → 「새 에셋 만들기」 → 「종류」의 「캐릭터」, 「그림 방식」의 「픽셀」', async () => {
        await control('새 에셋 만들기').click()
        await expect(page.getByRole('heading', { name: '새 에셋 만들기' })).toBeVisible()
        await control('캐릭터').click()
        await name.fill('등불지기 토리')
        await request.fill('둥근 모자와 남색 옷을 입고 작은 등불을 든 토리.')
        await expect(control('캐릭터')).toHaveAttribute('aria-pressed', 'true')
        await expect(control('그림 방식')).toHaveText('픽셀 ▾')
        await expect(make).toBeEnabled()
        await shot(page, '01-새-에셋')
      })

      await test.step('「게임 프로필」, 「화풍」, 「팔레트」, 「게임 크기」 → 「방향 세트」', async () => {
        await page.getByLabel('게임 프로필').selectOption('quarter')
        const styleButton = control('화풍')
        await expect(styleButton).toContainText('등불 마을 1판')
        await styleButton.click()
        await page.getByRole('group', { name: '고를 화풍' }).getByRole('button', { name: /등불 마을 1판 게임 기본/ }).click()
        const palettes = page.getByLabel('팔레트', { exact: true })
        const paletteName = palettes.getByRole('option', { name: /등불 팔레트 1판/ })
        await palettes.selectOption(await paletteName.getAttribute('value') ?? '')
        await openPart(page, 'view')
        await directions.selectOption({ label: '쿼터뷰 대각 4방향' })
        await expect(directions).toHaveValue('quarter')
        await expect(directions.getByRole('option', { name: /탑다운/ })).toBeDisabled()
        await expect(page.getByText(/4방향 · 기준 오른쪽 아래/).first()).toBeVisible()
        await shot(page, '02-게임-화풍-방향')
      })

      await test.step('「캐릭터 설정」 → 「몸 틀」, 「그림으로 새 몸 틀」', async () => {
        const body = control('사람형 (두발)')
        await body.click()
        await expect(body).toHaveAttribute('aria-pressed', 'true')
        await expect(page.getByLabel('이 캐릭터의 목표')).toHaveValue('move')
        await pickOtherBody(page, '몸 틀 없음 (나중에 더할 수 있음)')
        await control('그림으로 새 몸 틀').click()
        const sketch = page.getByRole('form', { name: '몸 그림 요청' })
        await sketch.getByRole('button', { name: '그만두기', exact: true }).click()
        await expect(name).toBeVisible()
        await expect(name).toHaveValue('등불지기 토리')
        await pickOtherBody(page, '몸 틀 없음 (나중에 더할 수 있음)')
        await control('그림으로 새 몸 틀').click()
        await sketch.getByLabel('몸 틀 이름').fill('등불 든 사람')
        await sketch.getByLabel('몸 설명').fill('두 발로 서서 한 손에 등불을 든 몸.')
        await control('1장').click()
        await control('몸 그림 요청').click()
        const candidates = page.getByRole('region', { name: '몸 그림 후보' })
        const firstSketch = candidates.getByRole('radio', { name: '실행 1 후보 1 고르기' })
        await expect(firstSketch).toBeEnabled({ timeout: 60_000 })
        await firstSketch.check()
        await expect(firstSketch).toBeChecked()
        await shot(page, '03-몸-틀')
        await candidates.getByRole('button', { name: '닫기', exact: true }).click()
        await shot(page, '03-몸-틀에서-복귀')
        await expect(page.getByRole('heading', { name: '새 에셋 만들기' })).toBeVisible()
        await expect(name).toHaveValue('등불지기 토리')
        await expect(request).toHaveValue('둥근 모자와 남색 옷을 입고 작은 등불을 든 토리.')
        await expect(page.getByLabel('게임 프로필')).toHaveValue('quarter')
        await openPart(page, 'view')
        await expect(directions).toBeVisible()
        await expect(directions).toHaveValue('quarter')
      })

      await test.step('「시안 요청 · AI」 또는 이미 쓸 그림이 있을 때 「에셋 만들기」', async () => {
        await expect(make).toHaveText('시안 요청 · AI')
        await control('네발짐승 (네발)').click()
        const goal = page.getByLabel('이 캐릭터의 목표')
        await goal.selectOption('stand')
        await openPart(page, 'view')
        await expect(directions).toHaveValue('')
        await openStart(page)
        const source = page.locator('#new-design-source')
        await source.selectOption({ label: '등불지기 밑그림 · 시안 1' })
        await expect(page.getByAltText('시작 그림 · 등불지기 밑그림 · 시안 1')).toBeVisible()
        await expect(control('사람형 (두발)')).toHaveAttribute('aria-pressed', 'true')
        await expect(goal).toHaveValue('move')
        await expect(directions).toHaveValue('quarter')
        await expect(make).toHaveText('에셋 만들기')
        const calls = await fixture.calls()
        const existing = new Set(await listAssetIds(lib))
        await make.click()
        await waitForTaskScreen(page, '디자인 고르기')
        await expect(page.getByRole('img', { name: '시안 1', exact: true }).first()).toBeVisible()
        const [createdId] = (await listAssetIds(lib)).filter((id) => !existing.has(id))
        const created = await openAsset(lib, createdId)
        expect(created.meta).toMatchObject({ name: '등불지기 토리', partRig: 'biped', mannequin: true, directionSet: 'quarter' })
        expect((await readCandidates(created))[0].blob).toBe(original.blob)
        expect(await fixture.calls()).toEqual(calls)
        await shot(page, '04-시안에서-만들기')
      })

      await test.step('「그림 방식」 → 「내 그림 가져오기」, 「2D 그림」, 「3D」', async () => {
        await backToLibrary(page)
        await control('새 에셋 만들기').click()
        await pickMethod(page, '내 그림 가져오기')
        await chooseFile(app, drawing)
        await control('PNG 한 장 고르기').click()
        await expect(page.getByText('cand1.png', { exact: true })).toBeVisible()
        await expect(control('그림 세트 가져오기')).toBeEnabled()
        await control('그림 방식').click()
        await expect(page.getByRole('group', { name: '그림 방식' }).getByRole('button', { name: '2D 그림', exact: true })).toContainText('2D 캐릭터 그림을 게임에 등록하는 방법이 아직 없습니다')
        await page.keyboard.press('Escape')
        await shot(page, '05-그림-방식')
        const previousAssets = new Set(await listAssetIds(lib))
        await control('그림 세트 가져오기').click()
        await expect(page.locator('.pic-area img').first()).toBeVisible()
        await expect(page.locator('.stage-side').getByRole('status').filter({ hasText: /^가져온 그림 · / }))
          .toHaveText('가져온 그림 · 방향 1 · 컷 1장')
        await control(/1판.*확정|확정.*1판/).click()
        const importedId = (await listAssetIds(lib)).find((id) => !previousAssets.has(id))!
        const imported = await openAsset(lib, importedId)
        await expect.poll(async () => (await new StageStore(imported, PICTURE_SET_STAGE).latestVersion())?.version).toBe(1)
        await backToLibrary(page)
        await control('새 에셋 만들기').click()
        await pickMethod(page, '3D')
        await expect(control('GLB 파일 고르기')).toBeVisible()
        await chooseFile(app, resolve('tests/fixtures/m9-3d/Kenney-character-a.glb'))
        await control('GLB 파일 고르기').click()
        await expect(page.getByText('Kenney-character-a.glb', { exact: true })).toBeVisible()
        await expect(control('GLB 가져오기')).toBeEnabled()
        await control('GLB 가져오기').click()
        await expect(page.getByRole('heading', { name: '모델', exact: true })).toBeVisible()
      })
    })
  } finally {
    await fixture.dispose()
  }
})
