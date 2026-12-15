// M13a 리뷰 중간 1, 2 (codex-b 재현을 고친 기대값으로): 부위 영역 이동은 모양 그림 밖으로 나가면 통째로 거절하고,
// 잘라낸 부위는 제자리 붙이기로 돌아온다. 영역을 끄는 사이 컷을 바꾸거나 Esc를 누르면 끌기가 취소된다.
import { _electron as electron, expect, test } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createMotion, readMotion } from '../../src/core/stages/motions'

const DARK = '#14121a'
const RED = '#c0602e'
const LIGHT = '#f0c09a'

/** A 6×6 two-part rig: body (back) and an arm (front) over the body's cells (2, 2) and (2, 3). */
function rigJson(): RigFolderJson {
  return {
    version: 1,
    char: 'test',
    body: 'biped',
    canvas: [6, 6],
    ground_y: 5,
    height: 6,
    bones: [
      { name: 'root', parent: null, pivot: [2, 4], radius: 2, part: 'torso' },
      { name: 'neck', parent: 'root', pivot: [2, 1], radius: 1, part: 'torso' },
      { name: 'arm_near_up', parent: 'neck', pivot: [2, 2], radius: 1, part: 'arm_near_up' }
    ],
    ik: {},
    slots: [
      { name: 'torso', bone: 'root', part: 'torso', bones: ['root', 'neck'] },
      { name: 'arm_near_up', bone: 'arm_near_up', part: 'arm_near_up', bones: ['arm_near_up'] }
    ],
    tips: { neck: [2, 0] },
    rest: null,
    thickness: { arm_near_up: 1 },
    edits: [],
    symbols: { '.': null, '1': DARK, '2': RED, '3': LIGHT },
    base: 'base.png'
  }
}

const PARTS = {
  torso: { at: [1, 0] as [number, number], rows: ['22', '11', '11', '11', '11', '1.'] },
  arm_near_up: { at: [2, 2] as [number, number], rows: ['3', '3'] }
}


test('부위 영역 이동이 모양 그림 밖으로 나가면 통째로 거절하고, 잘라낸 것은 제자리에 다시 붙는다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m13a-review-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, 'base.png')
    const sample = blankImage(6, 6)
    setPixel(sample, 2, 2, LIGHT)
    await writeFile(png, encodePng(sample))
    const { assetId } = await importPicture(lib, png, { name: '리그 시험', palette: [DARK, RED, LIGHT] })
    const meta = join(lib.root, 'assets', assetId, 'meta.json')
    await writeFile(meta, JSON.stringify({ ...JSON.parse(await readFile(meta, 'utf8')), partRig: 'biped' }))
    const asset = await openAsset(lib, assetId)
    const { layer } = await readRigFolder({ rig: rigJson(), parts: PARTS }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
    const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
    const base = new StageStore<PixelDocument>(asset, '06-parts')
    await base.createDraft(doc, 'tool:test')
    await base.commitVersion('human')
    const { stageId } = await createMotion({ root: lib.root, assetId }, { name: '팔 걷기', description: '팔을 움직입니다.', frameCount: 1, loop: false })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
    const { source } = await readMotion(stage)
    await stage.createDraft(doc, 'tool:test', { inputs: [source], startedFrom: source })
    const painted = async (): Promise<number> => {
      const layer = (await stage.readDraft()).document.layers[0]
      if (layer.kind !== 'rig-part') throw new Error('no rig layer')
      const placed = layer.frames.f1.find((p) => p.partId === 'arm_near_up')
      const shape = layer.shapes.find((s) => s.id === placed?.shapeId)
      if (!shape) throw new Error('no arm shape')
      const image = decodePng(await stage.asset.blobs.get(shape.image))
      let count = 0
      for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) if (pixelAt(image, x, y)) count++
      return count
    }
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(6000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '리그 시험', exact: true }).click()
      await page.getByRole('button', { name: /부위/ }).first().click()
      await page.getByRole('button', { name: '동작', exact: true }).click()
      await page.getByRole('button', { name: '팔 걷기', exact: false }).first().click()
      await page.getByRole('button', { name: '편집기에서 손질', exact: true }).click()
      await expect(page.locator('.ed-title')).toBeVisible()
      const hit = page.locator('.ed-hit')
      const box = await hit.boundingBox()
      if (!box) throw new Error('no canvas')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      const at = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
      await page.getByRole('button', { name: '부위 고르기', exact: true }).click()
      await page.mouse.click(...at(2, 2))
      // Motion editing must still allow both setup points to be dragged and undone.
      const original = (await stage.readDraft()).document
      const originalRig = original.layers.find((item) => item.kind === 'rig-part')
      if (!originalRig || originalRig.kind !== 'rig-part') throw new Error('no rig layer')
      const arm = originalRig.parts.find((item) => item.id === 'arm_near_up')
      if (!arm) throw new Error('no arm')
      // W70b 붙는 점 하나로: a pivot on its anchor is one handle that moves both; 도는 점 나누기 gives the pivot its own.
      const joined = arm.anchor.x === arm.pivot.x && arm.anchor.y === arm.pivot.y
      for (const which of ['anchor', 'pivot'] as const) {
        if (which === 'pivot' && joined) await page.getByRole('button', { name: '도는 점 나누기', exact: true }).click()
        const handle = page.locator(`.ed-rig-handle-${which}:not(.ed-rig-reference *)`)
        await expect(handle).toBeVisible()
        const bounds = await handle.boundingBox()
        if (!bounds) throw new Error(`no ${which} handle`)
        const dx = arm[which].x < original.width - 1 ? 1 : -1
        const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + dx * zoom, y, { steps: 4 })
        await page.mouse.up()
        await expect.poll(async () => {
          const layer = (await stage.readDraft()).document.layers.find((item) => item.kind === 'rig-part')
          return layer?.kind === 'rig-part' ? layer.parts.find((item) => item.id === arm.id)?.[which] : null
        }).toEqual({ x: arm[which].x + dx, y: arm[which].y })
        if (which === 'anchor' && joined) {
          const pivot = (await stage.readDraft()).document.layers.flatMap((item) => (item.kind === 'rig-part' ? item.parts : [])).find((item) => item.id === arm.id)?.pivot
          expect(pivot).toEqual({ x: arm.pivot.x + dx, y: arm.pivot.y })
        }
        await page.locator('.ed-history-btns').getByRole('button', { name: '되돌리기' }).click()
        await expect.poll(async () => documentHash((await stage.readDraft()).document)).toBe(documentHash(original))
      }
      const selectArm = async (): Promise<void> => {
        await page.keyboard.press('Escape')
        await page.keyboard.press('m')
        await page.mouse.move(...at(2, 2))
        await page.mouse.down()
        await page.mouse.move(...at(2, 3))
        await page.mouse.up()
        await expect(page.getByRole('toolbar', { name: '고른 영역' })).toBeVisible()
      }
      expect(await painted()).toBe(2)
      await selectArm()
      // The selection must own a drag already in progress, even if Option is pressed midway.
      const stack = page.locator('.ed-rig-layers')
      await page.mouse.move(...at(2, 2))
      await page.mouse.down()
      await page.keyboard.down('Alt')
      await expect(stack).toHaveCount(0)
      await page.keyboard.up('Alt')
      await page.mouse.up()
      await expect(page.getByRole('toolbar', { name: '고른 영역' })).toBeVisible()
      // With no drag, Option opens the stack and must not run area shortcuts.
      const selected = await page.locator('.ed-sel').getAttribute('style')
      await page.keyboard.down('Alt')
      await expect(stack).toHaveAttribute('data-phase', 'ready')
      await page.keyboard.press('ArrowRight')
      expect(await page.locator('.ed-sel').getAttribute('style')).toBe(selected)
      await page.keyboard.up('Alt')
      await expect(stack).toHaveCount(0)
      // Option stays with a focused selection list rather than opening the stack.
      await page.getByLabel('부위 순서 변경 범위').focus()
      await page.keyboard.down('Alt')
      await expect(stack).toHaveCount(0)
      await page.keyboard.up('Alt')
      await page.getByRole('button', { name: '사각형 선택', exact: true }).click()
      await page.keyboard.press('ArrowRight')
      await expect(page.getByText(/모양 그림\(1×2px\) 밖으로 2픽셀 나감 · 아무것도 안 바뀜/)).toBeVisible()
      expect(await painted()).toBe(2)
      await selectArm()
      await page.keyboard.press('Control+x')
      await expect.poll(painted).toBe(0)
      await page.keyboard.press('Control+Shift+v')
      await expect.poll(painted).toBe(2)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('영역을 끄는 사이 컷을 바꾸거나 Esc를 누르면 아무 컷도 바뀌지 않는다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m13a-review-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const png = join(temp, 'base.png')
    const first = blankImage(24, 16)
    setPixel(first, 2, 2, RED)
    await writeFile(png, encodePng(first))
    const { assetId } = await importPicture(lib, png, { name: '두 컷', palette: [DARK, RED] })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const { document: doc } = await stage.readDraft()
    const second = blankImage(24, 16)
    setPixel(second, 2, 2, DARK)
    const image = await stage.asset.blobs.put(encodePng(second), 'png')
    const layer = doc.layers[0]
    if (layer.kind !== 'pixel') throw new Error('no pixel layer')
    const { f1 } = layer.cels
    await stage.applyEdit({ author: 'tool:test', reason: '두번째 컷', baseHash: documentHash(doc), changes: [
      { type: 'value', path: ['frames'], before: doc.frames as never, after: [...doc.frames, { id: 'f2', durationMs: 120 }] as never },
      { type: 'value', path: ['layers', 0, 'cels'], before: layer.cels as never, after: { ...layer.cels, f2: { ...f1, image } } as never }
    ] })
    const cut = async (id: string): Promise<(string | null)[]> => {
      const { document: doc } = await stage.readDraft()
      const grid = await layerGrid(doc, { blobs: stage.asset.blobs }, doc.layers[0], id)
      return [grid.cells[2 * grid.width + 2], grid.cells[2 * grid.width + 3]]
    }
    const userData = join(temp, 'user')
    await mkdir(userData)
    await writeClassicSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(6000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '두 컷', exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기' }).click()
      await expect(page.locator('.ed-cut-chip')).toContainText('컷 1')
      const box = await page.locator('.ed-hit').boundingBox()
      if (!box) throw new Error('no canvas')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      const at = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
      expect(await cut('f1')).toEqual([RED, null])
      expect(await cut('f2')).toEqual([DARK, null])
      await page.keyboard.press('m')
      await page.mouse.click(...at(2, 2))
      await expect(page.getByRole('toolbar', { name: '고른 영역' })).toBeVisible()
      await page.mouse.move(...at(2, 2))
      await page.mouse.down()
      await page.mouse.move(...at(3, 2))
      await page.keyboard.press('.')
      await expect(page.locator('.ed-cut-chip')).toContainText('컷 2')
      await page.mouse.up()
      await expect(page.getByText('컷 바꿈 · 영역 끌기 취소함')).toBeVisible()
      expect(await cut('f2')).toEqual([DARK, null])
      expect(await cut('f1')).toEqual([RED, null])
      await page.keyboard.press('Escape')
      await page.mouse.click(...at(2, 2))
      await expect(page.getByRole('toolbar', { name: '고른 영역' })).toBeVisible()
      await page.mouse.move(...at(2, 2))
      await page.mouse.down()
      await page.mouse.move(...at(3, 2))
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await expect(page.getByText('영역 끌기 취소함', { exact: true })).toBeVisible()
      expect(await cut('f2')).toEqual([DARK, null])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
