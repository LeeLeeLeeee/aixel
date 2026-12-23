import materialPattern from '../../resources/rules/materialPattern.json'
import { materialThatGetsDenseAt8 } from '../materialPatternFixture'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths, listAssetIds, type Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { AssetOutputChoice } from '../../src/shared/assetInputs'
import { STAGE_SETUP_IPC } from '../../src/shared/stageSetup'
import { button, lnFixture } from './w74LnFixture'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'
import { inPanel, openPart, pickIn } from './newAsset'

requirePrereqs('python')

const T = 16

/** A stone tile in shades of `base`: courses with mortar lines, so the pattern survives the wall's light. */
function stone(base: [number, number, number], seed: number): Rgba {
  const image = blankImage(T, T)
  for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
    const mortar = y % 8 === 0 || (x + (Math.floor(y / 8) % 2) * 4) % 8 === 0
    const step = mortar ? -48 : ((x * 7 + y * 13 + seed * 5) % 3) * 12 - 12
    setPixel(image, x, y, `#${base.map((value) => Math.max(0, Math.min(255, value + step)).toString(16).padStart(2, '0')).join('')}`)
  }
  return image
}

/** Confirms a 마무리 판 of `asset` whose variants are `tiles`. */
async function publishMaterial(asset: AssetHandle, tiles: Rgba[]): Promise<void> {
  const stage = new StageStore<PixelDocument>(asset, '05-material')
  const size = tiles[0].width
  const palette = [...new Set(tiles.flatMap((tile) => Array.from({ length: size * size }, (_, i) => pixelAt(tile, i % size, Math.floor(i / size))!)))]
  const document = pixelDocument(size, size, palette, await asset.blobs.put(encodePng(tiles[0]), 'png'))
  const layer = document.layers[0]
  if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다')
  document.frames = []
  for (const [index, tile] of tiles.entries()) {
    const id = `f${index + 1}`
    document.frames.push({ id, durationMs: 100 })
    layer.cels[id] = { image: await asset.blobs.put(encodePng(tile), 'png'), x: 0, y: 0, z: 0 }
  }
  document.finish = { kind: 'material', route: 'drafts', swatch: null }
  await stage.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, await stage.hasDraft() ? await stage.readDraft() : null)
  await stage.commitVersion('human')
}

/** A material whose confirmed 마무리 has `tiles` as its variants. */
async function material(lib: Library, name: string, tiles: Rgba[], camera: 'top-down' | 'quarter'): Promise<AssetHandle> {
  const { asset } = await createKindAsset({ root: lib.root, name, request: name, gameId: camera,
    settings: { kind: 'material', material: { tileSize: tiles[0].width, view: 'top-down', repeat: 'both', variants: tiles.length as 1 | 2 | 3 | 4 } } })
  await publishMaterial(asset, tiles)
  return asset
}

async function topGame(lib: Library, camera: 'top-down' | 'quarter' = 'top-down'): Promise<void> {
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), `${camera}.json`), {
    schemaVersion: 1, gameId: camera, name: camera === 'quarter' ? '토리 쿼터뷰 게임' : '토리 위에서 본 게임', version: 1, view: 'top', camera,
    tileSize: { width: T, height: T }, palette: null, style: null, referenceHeight: null, characters: [], items: []
  })
}

async function finish(page: Page, preview: () => Promise<void>) {
  for (const stage of ['픽셀', '정리', '손질', '마무리']) {
    await expect(page.locator('.ws-state')).toHaveText('확정함')
    await button(page, '다음 단계로').click()
    await expect(currentStage(page)).toContainText(stage)
    if (stage === '픽셀' || stage === '마무리') await button(page, '실행').click()
    if (stage !== '손질') await button(page, '받기').click({ timeout: 30_000 })
    if (stage === '마무리') await preview()
    await page.getByRole('button', { name: /^1판으로 확정/ }).click()
  }
  await expect(page.locator('.ws-state')).toHaveText('확정함')
}

test('11. 벽 세트와 문틀 벌로 방 입구 만들기', async ({}, testInfo) => {
  test.setTimeout(240_000)
  test.skip(!process.env.AIXEL_TEST_PYTHON, '벽 세트·문틀 벌 제작에 필요한 Pillow·NumPy가 설치된 시험용 Python이 없습니다.')
  const fixture = await lnFixture('W97 토리의 방')
  try {
    const coarse = blankImage(T, T)
    for (let y = 0; y < T; y++) for (let x = 0; x < T; x++) {
      setPixel(coarse, x, y, x >= T / 4 && x < 3 * T / 4 ? '#aa6450' : '#784438')
    }
    for (const camera of ['top-down', 'quarter'] as const) {
      await topGame(fixture.library, camera)
      await material(fixture.library, `굵은 돌벽 ${camera}`, [coarse], camera)
      await material(fixture.library, `돌벽 ${camera}`, [coarse, stone([150, 140, 90], 2)], camera)
      await material(fixture.library, `돌바닥 ${camera}`, [stone([120, 100, 80], 3)], camera)
    }
    await material(fixture.library, '축소할 때 촘촘한 벽', [materialThatGetsDenseAt8()], 'top-down')
    await createKindAsset({ root: fixture.library.root, name: '먼저 만든 출구', request: '먼저 만든 출구',
      gameId: 'top-down', settings: { kind: 'prop', prop: {
        tileSize: T, footprint: { cols: 1, rows: 1 }, heightAllowance: 0, light: null, view: 'top-down',
        exitFrame: true, exitSide: 'up', exitState: 'closed', exitLayer: 'floor', exitSet: 'already_taken'
      } } })
    await fixture.run(async page => {
      for (const camera of ['top-down', 'quarter'] as const) {
        const shot = (name: string) => {
          const file = `11-${name}-${camera}.png`
          const output = process.env.W97_WALK_SHOTS
          return page.screenshot({ path: output ? join(output, file) : testInfo.outputPath(file) })
        }
        const seen = new Set(await listAssetIds(fixture.library))

        await test.step('「벽 세트」 → 「벽 모양」의 「상자 안」 → 「재질」, 「견본 방의 바닥」', async () => {
          await button(page, '새 에셋 만들기').click()
          await page.getByLabel('게임 프로필').selectOption(camera)
          await button(page, '벽 세트').click()
          await openPart(page, 'wall')
          const shape = page.locator('.new-stage-panel').getByRole('group', { name: '벽 모양' })
          await expect(shape.getByRole('button', { name: '상자 안', exact: true })).toHaveAttribute('aria-pressed', 'true')
          if (camera === 'quarter') await pickIn(page, 'variants', '2장')
          await openPart(page, 'wall')
          const material = page.getByLabel('재질', { exact: true })
          const floor = page.getByLabel('견본 방의 바닥')
          const warning = page.getByText('무늬가 촘촘함', { exact: true })
          await material.selectOption({ label: `굵은 돌벽 ${camera} · 1판` })
          await expect(warning).toHaveCount(0)
          const size = page.getByRole('group', { name: '한 칸 크기' })
          const redo = button(page, materialPattern.redo.label)
          await openPart(page, 'tile')
          await size.getByRole('button', { name: '64px', exact: true }).click()
          await openPart(page, 'wall')
          await material.selectOption({ label: '축소할 때 촘촘한 벽 · 1판' })
          await expect(warning).toHaveCount(0)
          await openPart(page, 'tile')
          await page.getByLabel('한 칸 크기 직접 (px)').fill('8')
          await openPart(page, 'floor')
          await floor.selectOption({ label: `돌바닥 ${camera}` })
          await openPart(page, 'wall')
          // W185: a larger material is drawn again on the wall's grid, so how it would look scaled down is not judged.
          await expect(page.getByText('이 재질은 64칸입니다.')).toBeVisible()
          await expect(inPanel(page, '8칸 벽에 맞게 새로 그리기')).toBeEnabled()
          await expect(warning).toHaveCount(0)
          await openPart(page, 'tile')
          await size.getByRole('button', { name: '게임 기본 16px', exact: true }).click()
          await openPart(page, 'wall')
          await material.selectOption({ label: `돌벽 ${camera} · 1판` })
          await expect(warning).toBeVisible()
          await expect(redo).toBeEnabled()
          await shot('00-scaled-material')
          await redo.click()
          await expect(currentStage(page)).toHaveText('마무리')
          await expect(page.getByLabel('손질할 내용')).toHaveValue(materialPattern.redo.reason)
          // W99 g3 B04: a material redraws all its variants together: no 0칸 lock, the whole cut is asked until cells are picked.
          await expect(button(page, '전체 다시 요청')).toBeEnabled()
          await page.locator('.tw-drawing.tw-mode-region').click({ position: { x: 40, y: 40 } })
          await expect(button(page, '선택한 1칸 다시 요청')).toBeEnabled()
          await shot('00-material-redo')
          await button(page, '라이브러리').click()
          await openPart(page, 'wall')
          await expect(material.locator('option:checked')).toHaveText(`돌벽 ${camera} · 1판`)
          await openPart(page, 'floor')
          await expect(floor.locator('option:checked')).toHaveText(`돌바닥 ${camera}`)
          await openPart(page, 'tile')
          await expect(page.getByText('한 칸 16×16px')).toBeVisible()
          await openPart(page, 'wall')
          await material.selectOption({ label: `굵은 돌벽 ${camera} · 1판` })
          const materialBox = await material.boundingBox()
          await material.selectOption({ label: `돌벽 ${camera} · 1판` })
          await expect(warning).toBeVisible({ timeout: 5000 })
          await shot('01-wall-form')
          expect(await material.boundingBox()).toEqual(materialBox)
          await button(page, '에셋 만들기').click()
          await expect(currentStage(page)).toHaveText('디자인')
          await expect(button(page, '시안 1로 확정')).toBeEnabled()
        })

        await test.step('「조각 시트」, 「견본 방」 → 「게임에 보내기」', async () => {
          await button(page, '시안 1로 확정').click()
          await openStage(page, '마무리')
          await button(page, '보기').click()
          const dark = page.getByRole('menuitemradio', { name: '어두움' })
          await dark.click()
          await expect(page.locator('.tw-empty')).toContainText('아직 그림이 없습니다')
          await shot('02-wall-empty')
          await expect.soft(page.locator('.ws-status')).not.toContainText('1×1 · 5배', { timeout: 1_000 })
          const toPixel = button(page, '픽셀로 가기')
          await expect.soft(toPixel).toBeVisible({ timeout: 1_000 })
          if (await toPixel.isVisible()) {
            await toPixel.click()
            await expect(currentStage(page)).toHaveText('픽셀')
          }
          await openStage(page, '디자인')
          await finish(page, async () => {
            await button(page, '조각 시트').click()
            await expect(button(page, '조각 시트')).toHaveAttribute('aria-pressed', 'true')
            await expect(page.locator('.tw-drawing')).toHaveCSS('background-color', 'rgb(0, 0, 0)')
            await button(page, '견본 방').click()
            if (camera === 'quarter') {
              const room = page.locator('canvas.tw-quarter-room')
              await expect.poll(() => room.evaluate((c: HTMLCanvasElement) => c.width)).not.toBe(300)
              const low = button(page, '앞벽 낮게')
              await low.click()
              await expect(low).toHaveAttribute('aria-pressed', 'true')
              const at = (await room.boundingBox())!
              await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2)
              await page.mouse.down()
              await page.mouse.move(at.x + at.width / 2 + 50, at.y + at.height / 2)
              await page.mouse.up()
              await expect(room).toHaveAttribute('aria-label', /90°/)
            } else {
              await expect(page.getByAltText('견본 방 · 十자 방과 네 방향 문 방')).toBeVisible()
            }
            await shot('02-wall-room')
          })
          const ids = (await listAssetIds(fixture.library)).filter(id => !seen.has(id))
          expect(ids).toHaveLength(1)
          seen.add(ids[0])
          await button(page, '게임에 보내기').click()
          await expect.poll(async () => {
            const json = await readFile(join(fixture.bundleDir(ids[0]), 'wall.json'), 'utf8').catch(() => null)
            return json && JSON.parse(json)
          }).toMatchObject({ view: camera, tileSize: T, variants: { count: camera === 'quarter' ? 2 : 4 } })
          const walls = decodePng(await readFile(join(fixture.bundleDir(ids[0]), 'walls.png')))
          expect(walls.width).toBeGreaterThan(T)
          expect(walls.data.some((value, index) => index % 4 === 3 && value > 0)).toBe(true)
        })

        await test.step('「이 벽에 맞는 문틀 벌 만들기」 → 「벽 세트」, 「문짝 재질」, 「잠김도 만들기」, 「벌 이름」 → 「에셋 만들기」', async () => {
          await button(page, '이 벽에 맞는 문틀 벌 만들기').click()
          await openPart(page, 'wall')
          await expect(page.getByLabel('벽 세트', { exact: true }).locator('option:checked')).toContainText(`돌벽 ${camera}`)
          await openPart(page, 'leaf')
          await page.getByLabel('문짝 재질', { exact: true }).selectOption({ label: `돌바닥 ${camera} · 1판` })
          await openPart(page, 'states')
          await page.getByLabel('잠김도 만들기').check()
          if (camera === 'top-down') {
            await page.getByLabel('벌 이름').fill('already_taken')
            await expect(page.locator('#door-set-name-note')).toContainText('문틀 소품이 이미 씁니다')
            await expect(button(page, '에셋 만들기')).toBeDisabled()
            await shot('03-door-name')
          }
          await page.getByLabel('벌 이름').fill(`tori_${camera.replace('-', '_')}`)
          await button(page, '에셋 만들기').click()
          await expect(page.getByRole('heading', { name: '디자인', exact: true })).toBeVisible()
          await expect(page.getByRole('button', { name: /^시안 1 .*벽 세트.*문짝 재질/ })).toBeVisible()
          await shot('03-door-design')
        })

        await test.step('「디자인」 → 「픽셀」 → 「정리」 → 「손질」 → 「마무리」', async () => {
          await button(page, '시안 1로 확정').click()
          for (const stage of ['픽셀', '정리', '손질', '마무리']) {
            await page.locator('.strip-box[title="' + stage + '"]').click()
            await expect(page.getByRole('heading', { name: stage, exact: true })).toBeVisible()
            if (stage === '픽셀' || stage === '마무리') await button(page, '실행').click()
            if (stage !== '손질') await button(page, '받기').click({ timeout: 30_000 })
            if (stage !== '마무리') await page.getByRole('button', { name: /^1판으로 확정/ }).click()
          }
        })

        await test.step('「조각 시트」 → 「견본 방」에서 문 상태와 방 보기 → 마무리 확정', async () => {
          await shot('04-door-sheet')
          await button(page, '견본 방').click()
          const room = page.locator('canvas.tw-quarter-room')
          const pixels = () => room.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
          await expect.poll(() => room.evaluate((canvas: HTMLCanvasElement) => canvas.width)).not.toBe(300)
          await expect(button(page, '닫힘')).toHaveAttribute('aria-pressed', 'true')
          const closed = await pixels()
          await button(page, '열림').click()
          await expect.poll(pixels).not.toBe(closed)
          const opened = await pixels()
          await button(page, '잠김').click()
          await expect.poll(pixels).not.toBe(opened)
          await expect.poll(pixels).not.toBe(closed)
          await expect(button(page, '잠김')).toHaveAttribute('aria-pressed', 'true')
          const locked = await pixels()
          await button(page, '끌어서 돌리기 · 0°').click()
          await expect(room).toHaveAttribute('aria-label', /90°/)
          await expect.poll(pixels).not.toBe(locked)
          if (camera === 'quarter') {
            const high = await pixels()
            await button(page, '앞벽 낮게').click()
            await expect(button(page, '앞벽 낮게')).toHaveAttribute('aria-pressed', 'true')
            await expect.poll(pixels).not.toBe(high)
          } else await expect(button(page, '앞벽 낮게')).toHaveCount(0)
          await shot('04-door-room')
          await button(page, '조각 시트').click()
          await page.getByRole('button', { name: /^1판으로 확정/ }).click()
          await expect(button(page, '게임에 보내기')).toBeEnabled()
        })

        await test.step('「게임에 보내기」', async () => {
          const newExports = async () => (await readdir(join(fixture.library.root, 'exports'))).filter(id => !id.startsWith('.'))
          const before = await newExports()
          await button(page, '게임에 보내기').click()
          const published = async () => (await newExports()).filter(id => !before.includes(id))
          const pieceCount = camera === 'quarter' ? 18 : 12
          await expect.poll(async () => (await published()).length, { timeout: 20_000 }).toBe(pieceCount)
          const pieces: string[] = []
          const sides = ['up', 'down', 'side', 'side-right']
          const orientations = camera === 'quarter'
            ? [...sides.map(side => `${side}/high`), 'down/low', 'side-right/low']
            : sides.map(side => `${side}/floor`)
          const states = ['closed', 'open', 'locked']
          const pictures = new Map<string, Buffer>()
          const publishedIds = (await published()).sort()
          const first = JSON.parse(await readFile(join(fixture.bundleDir(publishedIds[0]), 'export.json'), 'utf8'))
          const proofPath = join(fixture.library.root, 'exports', '.door-sets', first.doorSet.assetId + '.json')
          await expect.poll(() => readFile(proofPath, 'utf8').then(value => JSON.parse(value), () => null)).toMatchObject({
            version: 1, libraryId: first.libraryId, assetId: first.doorSet.assetId, exportVersion: first.exportVersion
          })
          const proof = JSON.parse(await readFile(proofPath, 'utf8'))
          expect([...proof.cells].sort()).toEqual(publishedIds)
          for (const id of publishedIds) {
            const dir = fixture.bundleDir(id)
            const manifest = JSON.parse(await readFile(join(dir, 'export.json'), 'utf8'))
            expect([...manifest.doorSet.cells].sort()).toEqual(publishedIds)
            const prop = JSON.parse(await readFile(join(dir, 'prop.json'), 'utf8'))
            expect(prop).toMatchObject({ exitFrame: true, tileSize: T, exitSet: `tori_${camera.replace('-', '_')}` })
            if (camera === 'quarter') expect(prop.exitLayer).toBeUndefined()
            else expect(prop.exitWallHeight).toBeUndefined()
            const key = `${prop.exitState}/${prop.exitSide}/${prop.exitWallHeight ?? prop.exitLayer}`
            pieces.push(key)
            const image = decodePng(await readFile(join(dir, 'prop.png')))
            expect([image.width, image.height]).toEqual([T, camera === 'quarter' ? T * 2 : T])
            const alpha = image.data.filter((_, index) => index % 4 === 3)
            expect(alpha.some(value => value > 0), key).toBe(true)
            pictures.set(key, Buffer.from(image.data))
          }
          expect(pieces.sort()).toEqual(states.flatMap(state => orientations.map(orientation => `${state}/${orientation}`)).sort())
          for (const orientation of orientations) {
            const closed = pictures.get(`closed/${orientation}`)!
            expect(closed.equals(pictures.get(`open/${orientation}`)!)).toBe(false)
            expect(closed.equals(pictures.get(`locked/${orientation}`)!)).toBe(false)
          }
          await shot('05-door-sent')
          await button(page, '라이브러리').click()
          const row = page.getByRole('row').filter({ has: button(page, `돌벽 ${camera} 벽 문틀`) })
          await expect(row).toBeVisible()
          await shot('06-door-library')
          await expect(row.getByRole('cell', { name: '문틀 벌', exact: true })).toBeVisible()
        })

        await test.step('「소품」 → 「방 출구 문틀」에서 이름 확인과 「문틀 벌 만들기」', async () => {
          await button(page, '새 에셋 만들기').click()
          await page.getByLabel('게임 프로필').selectOption(camera)
          await button(page, '소품').click()
          const suggestDoor = button(page, '문틀 벌 만들기')
          await expect(suggestDoor).toBeHidden()
          await openPart(page, 'exit')
          await page.getByRole('checkbox', { name: '방 출구 문틀' }).check()
          await expect(suggestDoor).toBeVisible()
          await page.getByLabel('요청 글', { exact: true }).fill('돌벽의 방 출구 문틀')
          await page.getByLabel('문틀 방향').selectOption('up')
          await page.getByLabel('문틀 상태').selectOption('closed')
          const setName = page.getByLabel('문틀 벌 이름')
          const make = page.getByRole('button', { name: /^에셋 만들기 · / })
          await setName.fill('unused_frame_set')
          await expect(make).toBeEnabled()
          await setName.fill(`tori_${camera.replace('-', '_')}`)
          const nameNote = page.locator('#prop-set-name-note')
          await expect(nameNote).toContainText('문틀 벌이 이미 씁니다')
          await expect(make).toBeDisabled()
          await nameNote.evaluate((note) => note.scrollIntoView({ block: 'center' }))
          await shot('06-exit-name')
          await suggestDoor.click()
          await openPart(page, 'wall')
          await expect(page.getByLabel('벽 세트', { exact: true }).locator('option:checked')).toContainText(`돌벽 ${camera}`)
          await button(page, '라이브러리').click()
        })
      }
    })
  } finally {
    await fixture.dispose()
  }
})

async function useAssetOutputs(app: ElectronApplication, outputs: AssetOutputChoice[]) {
  await app.evaluate(({ ipcMain }, { channel, outputs }) => {
    ipcMain.removeHandler(channel)
    ipcMain.handle(channel, () => ({ ok: true, outputs }))
  }, { channel: STAGE_SETUP_IPC.listAssetOutputs, outputs })
}

test('W98 리뷰 · 문틀 벌 권유에서 크기가 다른 벽을 비우고 벽을 직접 고른다', async () => {
  const fixture = await lnFixture('문틀 벌의 벽 선택')
  try {
    await topGame(fixture.library)
    await fixture.run(async (page, app) => {
      await useAssetOutputs(app, [32, 16, 16].map((tileSize, index) => {
        const assetId = `wall-${index}`
        return { assetId, name: `벽 ${index + 1}`, kind: 'wall', output: null,
          version: { assetId, stageId: '05-wall', version: 1, hash: `wall-hash-${index}` }, boxWall: { tileSize, view: 'top-down' } }
      }))
      await button(page, '새 에셋 만들기').click()
      await page.getByLabel('게임 프로필').selectOption('top-down')
      await button(page, '문틀 벌').click()
      const walls = page.getByLabel('벽 세트', { exact: true })
      await openPart(page, 'wall')
      await walls.selectOption({ label: '벽 1 · 1판 · 32px' })
      await button(page, '소품').click()
      await openPart(page, 'exit')
      await page.getByRole('checkbox', { name: '방 출구 문틀' }).check()
      await button(page, '문틀 벌 만들기').click()
      await openPart(page, 'wall')
      await expect(walls).toHaveValue('')
      await walls.selectOption({ label: '벽 3 · 1판 · 16px' })
      await expect(walls.locator('option:checked')).toHaveText('벽 3 · 1판 · 16px')
    })
  } finally {
    await fixture.dispose()
  }
})

test('W98 리뷰 · 긴 벌 이름 충돌에도 양쪽 안내 높이가 고정되고 전체 이름을 볼 수 있다', async () => {
  const fixture = await lnFixture('문틀 벌의 이름 안내')
  const owner = '눈 덮인 산길을 지나 만나는 오래된 돌문 '.repeat(12).trim()
  const exitSet = 'long_exit_set_name_already_used'
  try {
    await topGame(fixture.library)
    await fixture.run(async (page, app) => {
      await useAssetOutputs(app, [{ assetId: 'long-door', name: owner, kind: 'door', version: null, output: null, exitSet }])
      await button(page, '새 에셋 만들기').click()
      await page.getByLabel('게임 프로필').selectOption('top-down')
      for (const kind of ['소품', '문틀 벌']) {
        await test.step(kind, async () => {
          await button(page, kind).click()
          const prop = kind === '소품'
          if (prop) {
            await openPart(page, 'exit')
            await page.getByRole('checkbox', { name: '방 출구 문틀' }).check()
          }
          const input = page.getByLabel(prop ? '문틀 벌 이름' : '벌 이름', { exact: true })
          const note = page.locator(prop ? '#prop-set-name-note' : '#door-set-name-note')
          await expect(note).toBeEmpty()
          const height = () => note.evaluate((el) => el.getBoundingClientRect().height)
          const initialHeight = await height()
          await input.fill(exitSet)
          await expect(note).toContainText(owner)
          expect(await height()).toBe(initialHeight)
          await expect(note).toHaveCSS('text-overflow', 'ellipsis')
          expect(await note.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
          expect(await note.getAttribute('title')).toContain(owner)
          await input.clear()
          await expect(note).toBeEmpty()
          expect(await height()).toBe(initialHeight)
        })
      }
    }, 760)
  } finally {
    await fixture.dispose()
  }
})
