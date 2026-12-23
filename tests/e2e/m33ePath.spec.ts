/// <reference lib="dom" />

import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { savePath } from '../../src/core/effectPaths'
import { importPicture } from '../../src/core/importPicture'
import { readValueDraft } from '../../src/core/effectAssets'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { createPalette } from '../../src/core/palette'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { createMotion } from '../../src/core/stages/motions'
import { latestValueRequest } from '../../src/core/valueRequestStore'
import { EFFECT_FRAMES_STAGE } from '../../src/shared/kinds'
import { openNewAsset, pickMethod } from './newAsset'
import { button, lnFixture } from './w74LnFixture'

const DARK = '#14121a'
const RED = '#c0602e'

/** 32×32 인형 하나와 세 컷짜리 「베기」 동작(리그 없음), 프레임 이펙트 하나. */
async function library(temp: string): Promise<{ root: string; motion: string; frameAsset: string }> {
  registerBuiltinMethods()
  const lib = await createLibrary(join(temp, 'lib'), '시험')
  const image = blankImage(32, 32)
  for (let y = 6; y < 30; y++) for (let x = 12; x < 20; x++) setPixel(image, x, y, y < 12 ? RED : DARK)
  const png = join(temp, 'doll.png')
  await writeFile(png, encodePng(image))
  const { assetId } = await importPicture(lib, png, { name: '기사', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  await new StageStore<PixelDocument>(asset, '04-touch').commitVersion('human')
  const { stageId } = await createMotion({ root: lib.root, assetId }, { name: '베기', description: '벱니다', frameCount: 3, loop: false })
  const base = (await new StageStore<PixelDocument>(asset, '04-touch').latestVersion())!.document
  const first = base.frames[0].id
  const doc = {
    ...base,
    frames: [{ id: first, durationMs: 100 }, { id: 'c2', durationMs: 100 }, { id: 'c3', durationMs: 100 }],
    layers: base.layers.map((layer) => {
      const cels = (layer as unknown as { cels?: Record<string, unknown> }).cels
      return cels ? { ...layer, cels: { ...cels, c2: cels[first], c3: cels[first] } } : layer
    })
  } as PixelDocument
  await new StageStore<PixelDocument>(asset, stageId).createDraft(doc, 'human')
  const frame = await createKindAsset({ root: lib.root, name: '불꽃', request: '불꽃', gameId: null,
    settings: { kind: 'effect', effect: { frameWidth: 32, frameHeight: 32, frameCount: 4, durationMs: 80, loop: false } } })
  const firstEffect = new StageStore<PixelDocument>(frame.asset, '02-pixel')
  const flame = blankImage(32, 32)
  setPixel(flame, 16, 16, RED)
  await firstEffect.createDraft(pixelDocument(32, 32, [RED], await frame.asset.blobs.put(encodePng(flame), 'png')), 'human')
  await firstEffect.commitVersion('human')
  return { root: lib.root, motion: stageId, frameAsset: frame.asset.meta.assetId }
}

async function effectValuesAssets(root: string): Promise<string[]> {
  const ids: string[] = []
  // 만드는 중인 에셋은 `.asset-…` 임시 폴더에 있다가 옮겨집니다.
  for (const id of (await readdir(join(root, 'assets'))).filter((name) => !name.startsWith('.'))) {
    const meta = JSON.parse(await readFile(join(root, 'assets', id, 'meta.json'), 'utf8')) as { method: string }
    if (meta.method === 'effect-values') ids.push(id)
  }
  return ids
}

async function saveNamedPath(page: Page, name: string): Promise<void> {
  await button(page, '판으로 저장').click()
  const save = page.getByRole('dialog', { name: '경로 저장' })
  await save.getByLabel('경로 이름').fill(name)
  if (process.env.M33E_SHOTS && name === '큰 베기 궤적') await page.screenshot({ path: join(process.env.M33E_SHOTS, 'path-save.png') })
  await save.getByRole('button', { name: '저장', exact: true }).click()
}

async function openEmptyValue(page: Page): Promise<void> {
  await openNewAsset(page)
  await button(page, '이펙트').click()
  await pickMethod(page, '값으로 만들기', '만드는 법')
  await page.getByLabel('이름', { exact: true }).fill('경로 시험 이펙트')
  await button(page, '빈 편집기').click()
}

test('M33e 저장 팝업에서 원래 값 이펙트에 붙이면 게임·팔레트·요청과 경로 층이 유지된다', async () => {
  const fixture = await lnFixture('경로를 원래 값 이펙트에 붙이기')
  try {
    const { root } = fixture.library
    const profile = { gameId: 'test-path', version: 2 }
    const palette = await createPalette(fixture.library, '푸른 불꽃 팔레트', ['#001133', '#66ccff'])
    await writeFile(join(libraryPaths.profiles(root), 'test-path.json'), JSON.stringify({
      schemaVersion: 1, ...profile, view: 'side', referenceHeight: 32, tileSize: { width: 16, height: 16 },
      palette: null, style: null, characters: [], items: []
    }))
    await fixture.ai.setPlan({ values: [{ description: '푸른 고리', layers: [{ id: 'layer-1', style: 'ring',
      params: { color: '#66ccff', lifeMs: 240, startRadius: 2, endRadius: 20, thickness: 1, squash: 80 },
      trigger: 'inherit', delayMs: 0, follow: 'world', order: 0, offsetX: 0, offsetY: 0, scale: 1 }] }] })
    await fixture.run(async (page) => {
      const confirms: string[] = []
      page.on('dialog', async (dialog) => {
        confirms.push(dialog.message())
        await dialog.dismiss()
      })
      const name = '윤곽 불꽃'
      const request = '푸른 불꽃이 튀는 자리를 둘러싼 선'
      await openNewAsset(page)
      await button(page, '이펙트').click()
      await pickMethod(page, '값으로 만들기', '만드는 법')
      await page.getByLabel('게임 프로필', { exact: true }).selectOption(profile.gameId)
      await page.getByLabel('팔레트', { exact: true }).selectOption(`lib:${palette.paletteId}`)
      await page.getByLabel('이름', { exact: true }).fill(name)
      await page.getByLabel('말로 요청 (선택)').fill(request)
      await button(page, '선으로 모양 그리기').click()
      const canvas = page.getByTestId('path-canvas')
      await button(page, '점 잇기').click()
      const room = (await canvas.boundingBox())!
      for (const [x, y] of [[0.45, 0.50], [0.55, 0.45], [0.55, 0.55]]) {
        await canvas.click({ position: { x: room.width * x, y: room.height * y } })
      }
      await saveNamedPath(page, '푸른 테두리')
      const usePath = page.getByRole('dialog', { name: '이 경로 사용' })
      const shots = process.env.M33E_SHOTS
      await expect(usePath).toBeVisible()
      if (shots) await page.screenshot({ path: join(shots, 'path-use-new-target.png') })
      const attach = usePath.getByRole('button', { name: `${name}에 붙이기`, exact: true })
      await expect(attach).toBeEnabled({ timeout: 2_000 })
      await attach.click()
      await expect(usePath).toHaveCount(0)
      expect(confirms).toEqual([])
      const ids = await effectValuesAssets(root)
      expect(ids).toHaveLength(1)
      const asset = await openAsset(fixture.library, ids[0])
      expect(asset.meta).toMatchObject({ name, profile })
      expect(JSON.parse(await readFile(join(asset.dir, 'kind-request.json'), 'utf8'))).toMatchObject({
        request, palette: { paletteId: palette.paletteId, version: palette.version, colors: palette.colors }
      })
      await expect.poll(() => latestValueRequest(root, asset.meta.assetId)).toMatchObject({ request, base: { layers: [{ style: 'stroke' }] } })
      await expect.poll(async () => (await fixture.calls()).some((call) => call.codex && call.args.some((arg) => arg.includes(request)))).toBe(true)
      const { layers } = await readValueDraft(asset)
      expect(layers).toMatchObject([{ style: 'stroke', path: { revision: 1 } }])

      await button(page, '값 메뉴').click()
      await page.getByRole('group', { name: '값 메뉴' }).getByRole('button', { name: '경로 고르기', exact: true }).click()
      await page.getByRole('button', { name: '푸른 테두리 경로 고치기', exact: true }).click()
      await saveNamedPath(page, '고친 푸른 테두리')
      await expect(usePath).toBeVisible()
      await expect(usePath.getByRole('button', { name: '이 경로로 값 이펙트 만들기', exact: true })).toBeVisible()
      if (shots) await page.screenshot({ path: join(shots, 'path-use-existing-target.png') })
      await usePath.getByRole('button', { name: `${name}의 경로 선으로 붙이기`, exact: true }).click()
      await expect(usePath).toHaveCount(0)
      await expect.poll(async () => (await readValueDraft(asset)).layers)
        .toMatchObject([{ id: layers[0].id, style: 'stroke', path: { revision: 2 } }])
      expect(await effectValuesAssets(root)).toEqual(ids)
    })
  } finally {
    await fixture.dispose()
  }
})

test('M33e 경로를 나갈 때 저장할 변경만 묻고, 목록에서 지우기를 확인한다', async () => {
  const fixture = await lnFixture('경로를 나가거나 지우기')
  try {
    const name = '시험 곡선'
    await savePath(fixture.library.root, null, {
      kind: 'shape', view: 'side', name, meaning: '시험 선', use: 'effectShape', anchor: 'canvasCenter',
      backdrop: { width: 48, height: 48 }, closed: false, points: [{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }]
    })
    await fixture.run(async (page) => {
      const confirms: string[] = []
      let accept = false
      page.on('dialog', async (dialog) => {
        confirms.push(dialog.message())
        if (accept) await dialog.accept()
        else await dialog.dismiss()
      })
      await openEmptyValue(page)
      const card = page.getByRole('dialog', { name: '경로 고르기' })
      const row = card.getByRole('button', { name, exact: true })
      const edit = card.getByRole('button', { name: `${name} 경로 고치기`, exact: true })
      const openPicker = () => button(page, '+ 경로 선').click()

      await openPicker()
      await card.getByRole('button', { name: '새 경로 그리기' }).click()
      await button(page, '돌아가기').click()
      await openPicker()
      await expect(row).toBeVisible()
      const shots = process.env.M33E_SHOTS
      if (shots) await page.screenshot({ path: join(shots, 'path-picker-values.png') })

      await edit.click()
      await expect(page.getByTestId('path-saved')).toContainText('1판 저장됨')
      const canvas = page.getByTestId('path-canvas')
      const pixelAtY = (y: number) => canvas.evaluate((element: HTMLCanvasElement, offset) => {
        const context = element.getContext('2d')!
        const zoom = Math.min(element.width, element.height) / 56
        return Array.from(context.getImageData(Math.floor(element.width / 2), Math.floor(element.height / 2 + offset * zoom), 1, 1).data)
      }, y)
      const centerPixel = () => pixelAtY(0)
      const pointColor = [255, 225, 94, 255]
      await expect.poll(centerPixel).toEqual(pointColor)
      const pointCount = page.getByTestId('path-timing')
      await button(page, '점 잇기').click()
      await canvas.click({ position: { x: (await canvas.boundingBox())!.width / 2 + 7, y: (await canvas.boundingBox())!.height / 2 } })
      await expect(pointCount).toHaveText('점 4개')
      await button(page, '되돌리기').click()
      await expect(pointCount).toHaveText('점 3개')
      const startsAt = (await canvas.boundingBox())!
      const x = startsAt.x + startsAt.width / 2
      const y = startsAt.y + startsAt.height / 2
      const dragFromCenter = async () => {
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x - 42, y)
        await page.mouse.move(x - 42, y - 42)
        await page.mouse.up()
      }
      // 점 잇기에서 끌면 새 점을 찍지 않고 가까운 점을 옮깁니다.
      await dragFromCenter()
      await expect(pointCount).toHaveText('점 3개')
      await expect.poll(centerPixel).not.toEqual(pointColor)
      await button(page, '되돌리기').click()
      await expect.poll(centerPixel).toEqual(pointColor)
      // 한 획은 기존 점에서 시작해도 그 획으로 경로를 바꿉니다.
      await button(page, '한 획').click()
      await expect.poll(() => pixelAtY(10)).toEqual(pointColor)
      await dragFromCenter()
      await expect.poll(() => pixelAtY(10)).not.toEqual(pointColor)
      await expect.poll(centerPixel).toEqual(pointColor)
      await button(page, '되돌리기').click()
      await expect.poll(centerPixel).toEqual(pointColor)
      await button(page, '점 옮기기').click()
      await dragFromCenter()
      await expect.poll(centerPixel).not.toEqual(pointColor)
      await button(page, '되돌리기').click()
      await expect.poll(centerPixel).toEqual(pointColor)
      await button(page, '닫힌 선').click()
      await button(page, '되돌리기').click()
      await button(page, '돌아가기').click()
      await openPicker()
      expect(confirms).toEqual([])

      await edit.click()
      await button(page, '닫힌 선').click()
      for (const label of ['라이브러리', '돌아가기']) {
        await button(page, label).click()
        await expect(button(page, '닫힌 선')).toHaveAttribute('aria-pressed', 'true')
      }
      expect(confirms).toHaveLength(2)
      expect(confirms.every((message) => message.includes('저장하지 않았습니다'))).toBe(true)

      await saveNamedPath(page, name)
      const usePath = page.getByRole('dialog', { name: '이 경로 사용' })
      await usePath.getByRole('button', { name: '닫기', exact: true }).click()
      await button(page, '돌아가기').click()
      await openPicker()
      await expect(row).toBeVisible()
      expect(confirms).toHaveLength(2)

      const remove = card.getByRole('button', { name: `${name} 경로 지우기`, exact: true })
      await remove.click()
      await expect(row).toBeVisible()
      expect(confirms.at(-1)).toBe(`「${name}」 경로의 모든 판을 지울까요?`)
      accept = true
      await remove.click()
      await expect(card).toContainText('경로 없음')
    })
  } finally {
    await fixture.dispose()
  }
})

test('M33e 동작 위에서 무기 끝 길을 그리고 베기 궤적과 밑그림으로 쓰기', async () => {
  test.setTimeout(120_000)
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m33e-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root, motion, frameAsset } = await library(temp)
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })

    await expect(page.locator('.lib-main')).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('aixel:open-path', { detail: {} })))
    const pathTypes = page.getByRole('group', { name: '쓰임' })
    await expect(pathTypes.getByRole('button')).toHaveCount(3)
    for (const name of ['무기 끝 경로', '투사체 경로', '이펙트 모양']) {
      await expect(pathTypes.getByRole('button', { name, exact: true })).toBeVisible()
    }
    await expect(page.getByRole('heading', { name: '경로 사용', exact: true })).toHaveCount(0)
    const usePath = page.getByRole('dialog', { name: '이 경로 사용' })
    const openUse = page.getByRole('button', { name: '이 경로 사용', exact: true })
    await expect(usePath).toHaveCount(0)
    await expect(openUse).toBeDisabled()

    // 바탕: 첫 캐릭터와 동작. 리그가 없어 따라가기는 꺼지고 까닭이 글로.
    await expect(page.getByRole('combobox', { name: '공격자', exact: true })).toHaveValue(/.+/)
    await expect(page.getByTestId('path-timing')).toContainText('시점: 동작 컷 1에서 시작')
    await expect(page.getByRole('button', { name: '관절 끝 따라가기' })).toBeDisabled()
    await expect(page.getByRole('group', { name: '그리는 법' }).getByRole('status')).toHaveText('이 동작에 리그 없음 · 컷마다 누르기')
    await expect(page.getByRole('button', { name: '컷마다 누르기' })).toBeEnabled()

    const motionCard = page.getByRole('group', { name: '동작', exact: true }).getByRole('button', { name: /베기.*3컷/ })
    await expect(motionCard).toBeVisible()
    await expect(motionCard.locator('img')).toBeVisible()
    const starts = page.getByRole('group', { name: '시작 컷', exact: true })
    await starts.getByRole('radio', { name: '1컷', exact: true }).focus()
    await page.keyboard.press('ArrowRight')
    await expect(starts.getByRole('radio', { name: '2컷', exact: true })).toBeChecked()
    await page.keyboard.press('ArrowLeft')
    await expect(starts.getByRole('radio', { name: '1컷', exact: true })).toBeChecked()

    // 끌어서 그리기(1×): 끈 시각이 길의 시각.
    await page.getByText('경로 옵션', { exact: true }).click()
    await page.getByRole('group', { name: '속도' }).getByRole('button', { name: '1×' }).click()
    await page.getByText('경로 옵션', { exact: true }).click()
    const canvas = page.getByTestId('path-canvas')
    const box = (await canvas.boundingBox())!
    const clockStart = Date.now()
    await page.clock.install({ time: clockStart })
    await page.clock.pauseAt(clockStart + 1000)
    await page.mouse.move(box.x + box.width * 0.55, box.y + box.height * 0.3)
    await page.mouse.down()
    for (let i = 1; i <= 12; i++) {
      await page.clock.runFor(15)
      await page.mouse.move(box.x + box.width * (0.55 + i * 0.01), box.y + box.height * (0.3 + i * 0.03))
    }
    await page.mouse.up()
    await page.clock.resume()
    await expect(page.getByTestId('path-where')).toContainText(/\/ [1-9][0-9]*ms/)
    await expect(page.getByTestId('path-timing')).toContainText(/에서 끝남|더 감/)

    // 재생하고 컷을 넘겨도 그리는 칸 자리는 그대로.
    const where = page.getByTestId('path-where')
    await expect(where).toHaveText(/ · 0 \/ /)
    await page.getByRole('button', { name: '재생', exact: true }).click()
    await expect(where).toHaveText(/ · [1-9]\d* \/ /)
    await page.getByRole('button', { name: '컷 ▶', exact: true }).click()
    expect(await canvas.boundingBox()).toEqual(box)

    const shots = process.env.M33E_SHOTS
    for (const [width, height] of [[1440, 900], [1280, 760]]) {
      await page.setViewportSize({ width, height })
      await expect(canvas).toBeInViewport({ ratio: 1 })
      await expect(page.getByRole('button', { name: '컷 ▶', exact: true })).toBeInViewport({ ratio: 1 })
      if (shots) await page.screenshot({ path: join(shots, `path-drawn-${width}.png`) })
    }
    await saveNamedPath(page, '큰 베기 궤적')
    await expect(page.getByTestId('path-saved')).toContainText('1판 저장됨')
    await expect(usePath).toBeVisible({ timeout: 2_000 })
    for (const [width, height] of [[1280, 760], [1440, 900]]) {
      await page.setViewportSize({ width, height })
      await expect(usePath).toBeInViewport({ ratio: 1 })
      await expect(usePath.getByRole('button', { name: '밑그림으로 쓰기' })).toBeDisabled()
      await expect(usePath.getByRole('button', { name: '투사체 경로로 쓰기' })).toBeDisabled()
      if (shots) await page.screenshot({ path: join(shots, `path-use-${width}.png`) })
    }
    await page.keyboard.press('Escape')
    await expect(usePath).toHaveCount(0)
    await openUse.click()
    await expect(usePath).toBeVisible()

    // 베기 궤적 만들기 → 새 값 이펙트에 경로 선 층, 미리 보기 설정은 공격자 동작과 시작 컷.
    await usePath.getByRole('button', { name: '이 경로로 값 이펙트 만들기' }).click()
    await expect(usePath).toHaveCount(0)
    await expect.poll(() => effectValuesAssets(root)).toHaveLength(1)
    const [made] = await effectValuesAssets(root)
    const meta = JSON.parse(await readFile(join(root, 'assets', made, 'meta.json'), 'utf8')) as { name: string }
    expect(meta.name).toBe('큰 베기 궤적')
    await expect(page.getByText('큰 베기 궤적', { exact: true }).first()).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, 's1-f11-path-name.png') })
    const draft = JSON.parse(await readFile(join(root, 'assets', made, 'stages', 'values', 'draft.json'), 'utf8')) as { document: { layers: { style: string; path: { revision: number } }[] } }
    expect(draft.document.layers.map((l) => [l.style, l.path.revision])).toEqual([['stroke', 1]])
    // 발밑 기준 길은 층을 보정해 공격자 중심에 붙입니다.
    await expect.poll(async () => JSON.parse(await readFile(join(root, 'assets', made, 'preview.json'), 'utf8').catch(() => '{}')))
      .toMatchObject({ attacker: { motion }, startCut: 1, attach: 'attacker' })

    // 프레임 화면에서 저장한 판을 고르거나, 같은 밑그림 대상으로 편집기를 엽니다.
    await button(page, '라이브러리').click()
    await button(page, '불꽃').click()
    const classicFrames = page.locator('.strip-box[title="프레임"]')
    await expect(page.locator('.ws').or(classicFrames).first()).toBeVisible()
    if (await classicFrames.isVisible()) await classicFrames.click()
    const openPicker = button(page, '경로 고르기')
    await page.setViewportSize({ width: 1280, height: 760 })
    await expect(openPicker).toBeInViewport({ ratio: 1 })
    const picker = page.getByRole('dialog', { name: '경로 고르기' })
    const guide = async () => JSON.parse(await readFile(join(root, 'assets', frameAsset, 'kind-request.json'), 'utf8')).guide
    await openPicker.click()
    await picker.getByRole('button', { name: '큰 베기 궤적', exact: true }).click()
    await expect(picker.getByLabel('붙일 경로 판')).toHaveValue('1')
    await picker.getByRole('button', { name: '이 경로 쓰기' }).click()
    await expect(picker).toHaveCount(0)
    await expect.poll(guide).toMatchObject({ name: '큰 베기 궤적', path: { revision: 1 }, kind: 'timed' })

    await openPicker.click()
    await picker.getByRole('button', { name: '큰 베기 궤적 경로 고치기' }).click()
    await expect(page.getByTestId('path-saved')).toContainText('1판 저장됨 · 불꽃 밑그림에서 열림')
    if (shots) await page.screenshot({ path: join(shots, 'path-target.png') })
    await button(page, '돌아가기').click()
    await openPicker.click()
    await picker.getByRole('button', { name: '새 경로 그리기' }).click()
    await button(page, '점 잇기').click()
    for (const [x, y] of [[0.45, 0.50], [0.55, 0.45], [0.55, 0.55]]) {
      const room = (await canvas.boundingBox())!
      await canvas.click({ position: { x: room.width * x, y: room.height * y } })
    }
    await button(page, '저장하고 불꽃 밑그림으로 붙이기').click()
    const attach = page.getByRole('dialog', { name: '경로를 저장하고 붙이기' })
    await attach.getByLabel('경로 이름').fill('새 불꽃 밑그림')
    await attach.getByRole('button', { name: '저장하고 붙이기' }).click()
    await expect(openPicker).toBeEnabled()
    await expect.poll(guide).toMatchObject({ name: '새 불꽃 밑그림', path: { revision: 1 }, kind: 'shape' })
    const draftPath = join(root, 'assets', frameAsset, 'stages', EFFECT_FRAMES_STAGE, 'draft.json')
    const layers = (JSON.parse(await readFile(draftPath, 'utf8')).document as PixelDocument).layers
    expect(layers.filter(({ name }) => name.startsWith('밑그림 · '))).toMatchObject([{ name: '밑그림 · 새 불꽃 밑그림' }])
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

test('W102 컷마다 누르기의 점 이동과 재생 시간, 이름과 뜻의 되돌리기', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m33e-gestures-'))
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = await library(temp)
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(page.locator('.lib-main')).toBeVisible()
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('aixel:open-path', { detail: {} })))
    await expect(page.getByTestId('path-timing')).toContainText('동작 컷 1에서 시작')
    await button(page, '컷마다 누르기').click()
    const where = page.getByTestId('path-where')
    const canvas = page.getByTestId('path-canvas')
    const room = (await canvas.boundingBox())!
    const same = { x: Math.round(room.width * 0.45), y: Math.round(room.height * 0.55) }
    const other = { x: Math.round(room.width * 0.55), y: Math.round(room.height * 0.45) }
    await canvas.click({ position: same })
    await expect(where).toContainText('컷 2')
    await canvas.click({ position: same })
    await expect(where).toContainText('컷 3')
    await canvas.click({ position: other })
    await button(page, '◀ 컷').click()
    await expect(where).toContainText('컷 2')
    await page.mouse.move(room.x + same.x, room.y + same.y)
    await page.mouse.down()
    await page.mouse.move(room.x + same.x - 35, room.y + same.y - 32, { steps: 5 })
    await page.mouse.up()
    await expect(where).toHaveText('컷 2 · 100 / 200ms')

    const options = page.getByText('경로 옵션', { exact: true })
    await options.click()
    const slider = page.getByRole('slider', { name: '재생 시간' })
    await expect(slider).toHaveValue('200')
    const track = (await slider.boundingBox())!
    const trackY = track.y + track.height / 2
    await page.mouse.move(track.x + track.width * 0.12, trackY)
    await page.mouse.down()
    await page.mouse.move(track.x + track.width * 0.68, trackY, { steps: 12 })
    await page.mouse.up()
    const dragLength = await slider.inputValue()
    expect(Number(dragLength)).toBeGreaterThan(1000)
    const undo = button(page, '되돌리기')
    const redo = button(page, '다시 하기')
    await undo.click()
    await expect(slider).toHaveValue('200')
    await redo.click()
    await expect(slider).toHaveValue(dragLength)
    await undo.click()
    await slider.press('ArrowRight')
    await expect(slider).toHaveValue('210')
    await undo.click()
    await expect(slider).toHaveValue('200')
    await options.click()

    await button(page, '판으로 저장').click()
    const save = page.getByRole('dialog', { name: '경로 저장' })
    const name = save.getByLabel('경로 이름')
    const meaning = save.getByLabel('경로 뜻')
    await name.fill('바뀐 궤적 이름')
    await meaning.fill('바뀐 궤적 설명')
    await save.getByRole('button', { name: '저장', exact: true }).click()
    const usePath = page.getByRole('dialog', { name: '이 경로 사용' })
    await usePath.getByRole('button', { name: '닫기', exact: true }).click()

    const entries = await readdir(join(root, 'paths'))
    const saved = JSON.parse(await readFile(join(root, 'paths', entries[0], '1.json'), 'utf8'))
    expect(saved.points).toMatchObject([{ tMs: 0 }, { tMs: 100 }, { tMs: 200 }])
    expect(saved.points[1].x).toBeLessThan(saved.points[0].x)
    expect(saved.points[0].x).toBeLessThan(saved.points[2].x)

    for (const action of [undo, redo]) {
      await action.click()
      await button(page, '판으로 저장').click()
      await expect(name).toHaveValue('바뀐 궤적 이름')
      await expect(meaning).toHaveValue('바뀐 궤적 설명')
      await save.getByRole('button', { name: '취소', exact: true }).click()
    }
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})
