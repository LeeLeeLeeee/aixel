import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { paintDocumentFromPng, readPaintTile } from '../../src/core/methods/paint/tiles'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { openNewAsset } from './newAsset'
import { createKindAsset } from '../../src/core/stages/kinds'
import { confirmStage, openStage } from '../../src/core/stages/state'
import type { PaintDocument, PaintStageId } from '../../src/shared/paint'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const WIDTH = 320
const HEIGHT = 256
const FAINT = [173, 44, 29, 3]

function lantern(): Buffer {
  const img = blankImage(WIDTH, HEIGHT)
  for (let y = 0; y < HEIGHT; y++) {
    for (let x = 0; x < WIDTH; x++) {
      const dx = x - 160
      const dy = y - 134
      const glow = Math.max(0, 1 - Math.hypot(dx / 118, dy / 99))
      const halo = Math.abs(Math.hypot(dx, y - 61) - 19)
      let color = [236, 137, 37, Math.round(glow * glow * 216)]
      if (y < 62 && halo < 3) color = [185, 139, 75, 255]
      if (Math.abs(dx) < 47 && y >= 82 && y <= 192) {
        const edge = Math.abs(dx) > (y < 95 || y > 178 ? 35 : 40)
        const rib = y % 26 < 3 || Math.abs(dx) < 2
        color = edge || rib ? [115 + (x % 5) * 8, 71, 38, 250] : [250, 161 + (y % 26), 56, 188]
      }
      if (Math.abs(dx) < 56 && ((y > 74 && y < 84) || (y > 190 && y < 202))) color = [179, 125 + y % 8 * 6, 62, 255]
      img.data.set(color, (y * WIDTH + x) * 4)
    }
  }
  img.data.set(FAINT, (230 * WIDTH + 240) * 4)
  return encodePng(img)
}

test('paint editor saves and undoes each gesture, compares versions and previews kind layout', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-paint-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  try {
    const lib = await createLibrary(join(temp, 'lib'), '2D 그림 시험')
    const prepareProp = async (name: string, heightAllowance: number, view: 'side' | 'top-down') => {
      const { asset } = await createKindAsset({
        root: lib.root, name, request: '반투명 주황 유리와 황동 테두리가 있는 소품',
        gameId: null, method: 'paint', settings: { kind: 'prop', prop: {
          footprint: { cols: 1, rows: 1 }, tileSize: 16, heightAllowance, view,
          light: { color: 'warm', range: 'small' }, exitFrame: false
        } }
      })
      const target = (stageId: PaintStageId) => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
      const store = (stageId: PaintStageId) => new StageStore<PaintDocument>(asset, stageId)
      const doc = await paintDocumentFromPng(lantern(), asset.blobs, '등불과 빛')
      await store('01-design').createDraft(doc, 'human')
      await store('01-design').commitVersion('human')
      const refine = await openStage(target('02-refine'))
      await confirmStage(target('02-refine'), refine.draft!.documentHash)
      const refined = await store('02-refine').readVersion(1)
      const input = { assetId: asset.meta.assetId, stageId: '02-refine', version: 1, hash: refined.documentHash }
      await store('03-remove-background').createDraft(doc, 'human', { inputs: [input], startedFrom: input })
      await store('03-remove-background').commitVersion('human')
      return { asset, store }
    }
    const { asset, store } = await prepareProp('호박빛 등불', 0, 'side')
    await prepareProp('키 큰 등불', 5, 'top-down')
    // A pixel asset in the same library, opened at the end for a side-by-side screenshot of the two editors.
    const sample = blankImage(24, 16)
    for (let i = 4; i < 12; i++) setPixel(sample, i, 8, '#14121a')
    await writeFile(join(temp, '생쥐.png'), encodePng(sample))
    await importPicture(lib, join(temp, '생쥐.png'), { name: '픽셀 생쥐' })

    const userData = join(temp, 'electron')
    await mkdir(userData, { recursive: true })
    await writeFile(join(userData, 'stage-settings.json'), JSON.stringify({ pythonPath: process.env.AIXEL_TEST_PYTHON ?? 'python3', agyDraw: false }))
    const app = await electron.launch({
      args: ['.', '--user-data-dir=' + userData], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      // Parallel Electron workers can take the foreground while this test drives keyboard gestures.
      const session = await page.context().newCDPSession(page)
      await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const label = (name: string) => page.getByLabel(name, { exact: true })
      await page.setViewportSize({ width: 1280, height: 800 })
      // W66 (U6b): the kind and method buttons are on the 새 에셋 만들기 screen.
      await openNewAsset(page)
      await button('그림 방식').click()
      await expect(button('2D 그림')).toBeDisabled()
      await expect(page.getByText('2D 캐릭터 그림을 게임에 등록하는 방법이 아직 없습니다.', { exact: false })).toBeVisible()
      await page.keyboard.press('Escape')
      await button('소품').click()
      await button('그림 방식').click()
      await expect(button('2D 그림')).toBeEnabled()
      await button('2D 그림').click()
      await button('그림 방식').click()
      await expect(button('2D 그림')).toHaveAttribute('aria-pressed', 'true')
      await page.keyboard.press('Escape')
      await button('그만두기').click()

      await button('호박빛 등불').click()
      await page.getByRole('button', { name: /다듬기/ }).click()
      await button('보기').click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
      await button('2D 편집기 열기').click()
      const canvas = page.locator('.pe-canvas')
      await expect(canvas).toBeVisible()
      await expect(button('다시 요청 · AI')).toBeDisabled()
      await expect(page.getByText('마스크 붓으로 다시 그릴 곳 표시 먼저')).toBeVisible()
      await expect(button('레이어 삭제')).toBeDisabled()
      await expect(page.getByText('마지막 레이어는 못 지움')).toBeVisible()
      const workspace = page.locator('.pe-view')
      const originalBox = await workspace.boundingBox()
      // The header confirms like the pixel editor's, with the reason beside a disabled button.
      await expect(button('판 확정')).toBeDisabled()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')
      await expect(page.getByText('고른 레이어: 등불과 빛')).toBeVisible()

      // Choosing any tool (or drawing a selection) moves nothing below the tool settings.
      const undo = button('되돌리기')
      const addLayer = button('레이어 추가')
      const top = async () => [(await undo.boundingBox())!.y, (await addLayer.boundingBox())!.y]
      const tops = await top()
      for (const name of ['지우개', '사각형 선택', '자유 선택', '이동·변형', '마스크 붓', '마스크 지움', '화면 이동', '붓']) {
        await button(name).click()
        await expect(page.locator('.pe-props h2')).toHaveText(`도구 · ${name}`)
        expect(await top()).toEqual(tops)
        expect(await page.locator('.pe-props').evaluate((el) => el.scrollHeight <= el.clientHeight), name).toBe(true)
      }
      const draft = store('02-refine')
      const hash = async () => documentHash((await draft.readDraft()).document)

      async function drag(points: [number, number][]) {
        const box = await canvas.boundingBox()
        if (!box) throw new Error('캔버스를 찾을 수 없습니다.')
        const at = ([x, y]: [number, number]): [number, number] =>
          [box.x + (x + 0.5) * box.width / WIDTH, box.y + (y + 0.5) * box.height / HEIGHT]
        await page.mouse.move(...at(points[0]))
        await page.mouse.down()
        for (const point of points.slice(1)) await page.mouse.move(...at(point), { steps: 3 })
        await page.mouse.up()
      }

      async function edit(action: () => Promise<void>) {
        const before = await draft.readDraft()
        const oldHash = documentHash(before.document)
        await action()
        await expect.poll(async () => (await draft.readDraft()).history.done.length).toBe(before.history.done.length + 1)
        const after = await hash()
        expect(after).not.toBe(oldHash)
        await button('되돌리기').click()
        await expect.poll(hash).toBe(oldHash)
        await button('다시 하기').click()
        await expect.poll(hash).toBe(after)
        await expect(undo).toBeEnabled()
        await expect(button('다시 하기')).toBeDisabled()
      }

      await label('붓 색').fill('#ffd482')
      await page.getByRole('group', { name: '붓 크기' }).getByRole('button', { name: '보통' }).click()
      await page.getByRole('group', { name: '붓 불투명도' }).getByRole('button', { name: '중간' }).click()
      await expect(page.getByRole('group', { name: '붓 불투명도' })).toContainText('붓 불투명도 · 중간')
      await canvas.hover()
      await page.mouse.wheel(0, -100)
      await expect(page.getByRole('group', { name: '보기 크기' })).toContainText('125%')
      await button('화면 맞춤').click()
      await expect(page.getByRole('group', { name: '보기 크기' })).toContainText('100%')
      await edit(() => drag([[125, 112], [142, 123], [150, 134]]))
      await expect(button('판 확정')).toBeEnabled()
      const drawn = (await draft.readDraft()).document
      const tile = await readPaintTile(asset.blobs, drawn.canvas, drawn.layers[0].tiles.find(({ x, y }) => x === 0 && y === 0)!)
      expect([...tile.data.subarray((230 * 256 + 240) * 4, (230 * 256 + 241) * 4)]).toEqual(FAINT)

      await button('지우개').click()
      await edit(() => drag([[118, 93], [127, 96]]))
      await button('사각형 선택').click()
      const clearTop = (await button('선택 해제').boundingBox())!.y
      await drag([[105, 80], [204, 180]])
      expect((await button('선택 해제').boundingBox())!.y).toBe(clearTop)
      expect(await top()).toEqual(tops)
      await edit(() => button('선택 적용').click())
      await button('자유 선택').click()
      await drag([[123, 100], [185, 102], [197, 158], [150, 173], [123, 100]])
      await edit(() => button('선택 적용').click())

      await button('이동·변형').click()
      await drag([[160, 130], [-140, 130]])
      await expect(button('변형 적용')).toBeDisabled()
      await expect(page.getByText(/캔버스 밖은 잘림/)).toBeVisible()
      await button('변형 취소').click()
      await edit(() => drag([[160, 130], [172, 130]]))
      await edit(async () => {
        const rotate = button('그림 회전')
        await expect(rotate).toBeEnabled()
        await rotate.focus()
        await expect(rotate).toBeFocused()
        await page.keyboard.press('ArrowRight')
      })
      await edit(async () => {
        const resize = button('그림 크기 바꾸기')
        await expect(resize).toBeEnabled()
        const box = await resize.boundingBox()
        if (!box) throw new Error('크기 손잡이가 없습니다.')
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x - 6, y - 6, { steps: 4 })
        await page.mouse.up()
      })
      if (shots) await page.screenshot({ path: join(shots, 'paint-transform-1280.png') })
      await button('마스크 붓').click()
      await edit(() => drag([[142, 122], [158, 136], [174, 145]]))
      await button('마스크 지움').click()
      await page.getByRole('group', { name: '붓 크기' }).getByRole('button', { name: '가늘게', exact: true }).click()
      await edit(() => drag([[143, 124], [148, 129]]))
      await button('다시 요청 · AI').click()
      const blend = page.getByRole('group', { name: '가장자리 섞기' })
      await blend.getByRole('button', { name: '좁게' }).click()
      await expect(blend.getByRole('button', { name: '좁게' })).toHaveAttribute('aria-pressed', 'true')
      if (shots) await page.screenshot({ path: join(shots, 'paint-redraw-1280.png') })
      await expect(button('다시 그리기 · AI')).toBeDisabled()
      await expect(page.getByText('다시 그릴 이유 먼저')).toBeVisible()
      await button('다시 요청 · AI').click()
      expect(await workspace.boundingBox()).toEqual(originalBox)

      await edit(() => button('레이어 추가').click())
      await edit(async () => {
        await label('레이어 이름').fill('광택')
        await label('레이어 이름').press('Enter')
      })
      await edit(() => page.getByRole('group', { name: '레이어 불투명도' }).getByRole('button', { name: '중간' }).click())
      await edit(() => button('뒤로').click())
      await edit(() => label('레이어 보이기').click())
      await edit(() => button('레이어 삭제').click())
      await expect(page.locator('.ed-state')).not.toHaveText(/읽는 중/)
      expect(await page.locator('.ed-side').evaluate((el) => el.scrollHeight <= el.clientHeight)).toBe(true)
      if (shots) await page.screenshot({ path: join(shots, 'paint-editor-1280.png') })

      await page.getByRole('button', { name: '전후 비교 끔' }).click()
      await expect(button('전후 비교 선')).toBeVisible()
      await expect(page.locator('.pe-center .pic')).toContainText('확정한 1판')
      await button('전후 비교 선').press('ArrowRight')
      await expect(page.locator('.pe-center .pic-line')).toHaveAttribute('style', 'left: 52%;')
      expect(await workspace.boundingBox()).toEqual(originalBox)
      await page.setViewportSize({ width: 2560, height: 1440 })
      if (shots) await page.screenshot({ path: join(shots, 'paint-compare-2560.png') })

      await page.setViewportSize({ width: 1280, height: 800 })
      await button('전후 비교 켬').click()
      await button('이동·변형').click()
      const oldDraft = await draft.readDraft()
      const otherImage = blankImage(WIDTH, HEIGHT)
      setPixel(otherImage, 300, 100, '#ff00ff')
      const secondTile = (await paintDocumentFromPng(encodePng(otherImage), asset.blobs, '바뀐 레이어')).layers[0].tiles[0]
      expect(secondTile).toMatchObject({ x: 1, y: 0 })
      const otherDraft = {
        ...oldDraft.document,
        layers: oldDraft.document.layers.map((layer, i) => i !== 0 ? layer : {
          ...layer, name: '바뀐 레이어', tiles: [...layer.tiles.filter(({ x, y }) => x !== 1 || y !== 0), secondTile]
        })
      }
      expect(oldDraft.document.layers[0].tiles.some(({ x, y }) => x === 1 && y === 0)).toBe(true)
      await draft.replaceDraft(otherDraft, 'human', oldDraft.origin ?? { inputs: [], startedFrom: null }, oldDraft)

      // Start a refresh, then pause a transform save while the refresh replaces its source tiles.
      await page.evaluate(() => {
        const decode = window.createImageBitmap
        window.createImageBitmap = new Proxy(decode, {
          apply(original, receiver, args) {
            window.createImageBitmap = decode
            document.body.dataset.paintDecoding = 'paused'
            return new Promise<ImageBitmap>((resolve, reject) => {
              window.addEventListener('test:resume-paint-decoding', () => {
                void (Reflect.apply(original, receiver, args) as Promise<ImageBitmap>).then(resolve, reject)
              }, { once: true })
            })
          }
        })
        const encode = HTMLCanvasElement.prototype.toBlob
        HTMLCanvasElement.prototype.toBlob = function (...args: Parameters<HTMLCanvasElement['toBlob']>) {
          HTMLCanvasElement.prototype.toBlob = encode
          document.body.dataset.paintEncoding = 'paused'
          window.addEventListener('test:resume-paint-encoding', () => encode.apply(this, args), { once: true })
        }
        window.dispatchEvent(new Event('focus'))
      })
      await expect(page.locator('body')).toHaveAttribute('data-paint-decoding', 'paused')
      await button('그림 회전').press('ArrowRight')
      await expect(page.locator('body')).toHaveAttribute('data-paint-encoding', 'paused')
      await page.evaluate(() => window.dispatchEvent(new Event('test:resume-paint-decoding')))
      await expect(page.getByText('고른 레이어: 바뀐 레이어')).toBeVisible()
      await page.evaluate(() => window.dispatchEvent(new Event('test:resume-paint-encoding')))
      await expect(page.getByText('그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요.')).toBeVisible()
      expect(await hash()).toBe(documentHash(otherDraft))

      await button('단계 화면으로').click()
      await page.locator('button.strip-box[title="배경 지우기"], button.strip-box[title="배경 지우기 · 보는 중"]').click()
      const erase = button('지울 곳')
      const keep = button('남길 곳')
      await expect(erase.locator('.stage-picked')).toBeVisible()
      const keepBounds = await keep.boundingBox()
      await keep.click()
      await expect(keep.locator('.stage-picked')).toBeVisible()
      await expect(erase.locator('.stage-picked')).toBeHidden()
      expect(await keep.boundingBox()).toEqual(keepBounds)
      await page.getByRole('img', { name: '지울 곳과 남길 곳을 표시할 입력 그림' }).click()
      await expect(page.locator('.paint-mask [data-mark="keep"]')).toHaveCount(1)
      await expect(page.locator('.paint-mask [data-mark="erase"]')).toHaveCount(0)

      await page.getByRole('button', { name: /크기 맞춤/ }).click()
      await expect(page.getByRole('group', { name: '출력 캔버스에서 그림과 기준점 미리보기' })).toBeVisible()
      const fitGroup = page.getByRole('group', { name: '배치에서 고칠 항목' })
      const fitBoxes = () => fitGroup.getByRole('button').evaluateAll((buttons) => buttons.map((entry) => {
        const { offsetLeft, offsetTop, offsetWidth, offsetHeight } = entry as HTMLButtonElement
        return { offsetLeft, offsetTop, offsetWidth, offsetHeight }
      }))
      await expect(button('그림').locator('.stage-picked')).toBeVisible()
      expect(await button('배치 그림 크기').boundingBox()).toMatchObject({ width: 36, height: 36 })
      const readout = page.locator('.paint-fit-readout')
      const imageBefore = await readout.innerText()
      const imageX = Number(imageBefore.match(/그림 · (-?\d+),/)?.[1])
      await button('그림 배치 끌기').press('ArrowRight')
      await expect(readout).toContainText('그림 · ' + (imageX + 1) + ',')
      await button('배치 되돌리기').click()
      await expect(readout).toHaveText(imageBefore)
      await button('배치 그림 크기').press('ArrowRight')
      await expect(readout).not.toHaveText(imageBefore)
      await button('배치 되돌리기').click()
      await expect(readout).toHaveText(imageBefore)

      const fitBefore = await fitBoxes()
      await button('기준점').click()
      await expect(button('기준점').locator('.stage-picked')).toBeVisible()
      await expect(button('그림').locator('.stage-picked')).toBeHidden()
      expect(await fitBoxes()).toEqual(fitBefore)
      const marker = button('기준점 끌기')
      await marker.scrollIntoViewIfNeeded()
      const position = await marker.getAttribute('style')
      const [, x, y] = (await readout.innerText()).match(/기준점 · (\d+), (\d+)px/) ?? []
      const beforeAnchor = Number(x)
      const anchorY = Number(y)
      const bounds = await marker.boundingBox()
      const previewBounds = await page.locator('.paint-fit-preview').boundingBox()
      if (!bounds || !previewBounds) throw new Error('기준점 미리보기가 없습니다.')
      expect(bounds).toMatchObject({ width: 36, height: 36 })
      await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2)
      await page.mouse.down()
      await page.mouse.move(bounds.x + bounds.width / 2 - previewBounds.width / 16, bounds.y + bounds.height / 2, { steps: 3 })
      await page.mouse.up()
      await expect(readout).toHaveText('기준점 · ' + (beforeAnchor - 1) + ', ' + anchorY + 'px')
      await expect(marker).not.toHaveAttribute('style', position!)

      await button('빛 자리').click()
      await expect(button('빛 자리 끌기')).toBeEnabled()
      expect(await button('빛 자리 끌기').boundingBox()).toMatchObject({ width: 36, height: 36 })
      await button('부딪히는 영역').click()
      expect(await button('부딪히는 영역 오른쪽 가장자리').boundingBox()).toMatchObject({ width: 36, height: 36 })
      const collision = await readout.innerText()
      await button('부딪히는 영역 오른쪽 가장자리').press('ArrowLeft')
      await expect(readout).not.toHaveText(collision)
      await button('배치 되돌리기').click()
      await expect(readout).toHaveText(collision)
      if (shots) await page.screenshot({ path: join(shots, 'paint-layout-1280.png') })
      await page.locator('.card').filter({ has: page.getByRole('heading', { name: '스크립트 실행' }) }).getByRole('button', { name: '실행', exact: true }).click()
      await expect(button('받기')).toBeEnabled({ timeout: 60_000 })
      await button('받기').click()
      await expect(page.locator('.strip-box', { hasText: '크기 맞춤' })).toContainText('작업본')
      expect((await store('04-fit').readDraft()).document.layout).toMatchObject({ kind: 'prop', anchor: [beforeAnchor - 1, anchorY] })
      await page.getByRole('button', { name: '라이브러리' }).first().click()
      await button('키 큰 등불').click()
      await page.getByRole('button', { name: /크기 맞춤/ }).click()
      await button('보기').click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
      await button('부딪히는 영역').click()
      await button('부딪히는 영역 옮기기').scrollIntoViewIfNeeded()
      const narrowCollision = await readout.innerText()
      for (const grip of ['옮기기', '왼쪽 가장자리', '오른쪽 가장자리', '위 가장자리', '아래 가장자리']) {
        const handle = button('부딪히는 영역 ' + grip)
        const box = await handle.boundingBox()
        expect(box).toMatchObject({ width: 36, height: 36 })
        expect(await handle.evaluate((element) => {
          const { left, top, right, bottom } = element.getBoundingClientRect()
          return [left + 4, right - 4].every((x) => [top + 4, bottom - 4].every((y) =>
            element.contains(document.elementFromPoint(x, y))))
        })).toBe(true)
      }
      const rightGrip = button('부딪히는 영역 오른쪽 가장자리')
      await rightGrip.scrollIntoViewIfNeeded()
      const rightBounds = await rightGrip.boundingBox()
      if (!rightBounds) throw new Error('오른쪽 가장자리를 잡을 수 없습니다.')
      await page.mouse.move(rightBounds.x + 18, rightBounds.y + 18)
      await page.mouse.down()
      await page.mouse.move(rightBounds.x + 10, rightBounds.y + 18, { steps: 3 })
      await page.mouse.up()
      await expect(readout).not.toHaveText(narrowCollision)
      await button('배치 되돌리기').click()
      await expect(readout).toHaveText(narrowCollision)
      if (shots) {
        await page.getByRole('button', { name: '라이브러리' }).first().click()
        await button('픽셀 생쥐').click()
        await button('직접 고치기').click()
        await expect(page.locator('h1')).toContainText('편집기')
        await page.screenshot({ path: join(shots, 'pixel-editor-1280.png') })
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
