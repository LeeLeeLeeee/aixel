import { _electron as electron, expect, test } from '@playwright/test'
import { pauseIpc, writeTestSettings } from './taskFixture'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createMotion, readMotion, settingsPath } from '../../src/core/stages/motions'
import { EDITOR_IPC } from '../../src/shared/api'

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
    const { stageId } = await createMotion({ root: lib.root, assetId }, { name: '팔 걷기', description: '팔을 움직입니다.', frameCount: 2, loop: false })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
    const settings = await readMotion(stage)
    await writeFile(settingsPath(stage), JSON.stringify({ ...settings, picture: 'parts' }))
    const { source } = settings
    await stage.createDraft({
      ...doc,
      frames: [...doc.frames, { id: 'f2', durationMs: 100 }],
      layers: [{ ...layer, frames: { ...layer.frames, f2: layer.frames.f1 }, needsRebuild: ['f1', 'f2'] }]
    }, 'tool:test', { inputs: [source], startedFrom: source })
    const armPixels = async (): Promise<(string | null)[]> => {
      const layer = (await stage.readDraft()).document.layers[0]
      if (layer.kind !== 'rig-part') throw new Error('no rig layer')
      const placed = layer.frames.f1.find((p) => p.partId === 'arm_near_up')
      const shape = layer.shapes.find((s) => s.id === placed?.shapeId)
      if (!shape) throw new Error('no arm shape')
      const image = decodePng(await stage.asset.blobs.get(shape.image))
      return [pixelAt(image, 0, 0), pixelAt(image, 0, 1)]
    }
    const userData = join(temp, 'user')
    await writeTestSettings(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(6000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '리그 시험', exact: true }).click()

      await page.getByRole('group', { name: '단계', exact: true }).getByRole('button', { name: /^동작 / }).click()
      await expect(page.locator('.ws-crumb-menu').filter({ hasText: '팔 걷기' })).toBeVisible()
      const hit = page.locator('.ed-hit')
      await expect(hit).toBeVisible()
      const box = await hit.boundingBox()
      if (!box) throw new Error('캔버스가 보이지 않습니다')
      const zoom = box.width / doc.width
      const at = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
      await page.getByRole('button', { name: '부위 고르기', exact: true }).click()
      await page.mouse.click(...at(1, 1))
      const bone = page.getByRole('combobox', { name: '돌릴 관절' })
      await expect(bone).toHaveValue('root')
      await bone.selectOption('neck')
      await expect(bone).toHaveValue('neck')
      await expect(page.getByRole('button', { name: /neck 회전 손잡이$/ })).toBeVisible()
      await page.mouse.click(...at(2, 2))

      const region = page.getByRole('toolbar', { name: '고른 영역' })
      const selectArm = async (): Promise<void> => {
        await page.keyboard.press('Escape')
        await page.getByRole('button', { name: '사각형 선택', exact: true }).click()
        await page.mouse.move(...at(2, 2))
        await page.mouse.down()
        await page.mouse.move(...at(2, 3))
        await page.mouse.up()
        await expect(region).toBeVisible()
      }
      const original = await stage.readDraft()
      const hash = async () => documentHash((await stage.readDraft()).document)
      expect(await armPixels()).toEqual([LIGHT, LIGHT])
      await selectArm()
      await page.keyboard.press('ArrowRight')
      await expect(page.locator('.ws-note')).toContainText(/모양 그림\(1×2px\) 밖으로 2픽셀 나감 · 아무것도 안 바뀜/)
      expect(await hash()).toBe(documentHash(original.document))
      expect((await stage.readDraft()).history).toEqual(original.history)

      await selectArm()
      const cutting = await pauseIpc(app, EDITOR_IPC.act)
      await page.keyboard.press('Control+x')
      await cutting.wait()
      await expect.poll(armPixels).toEqual([null, null])
      const cutHash = await hash()
      await page.keyboard.press('Control+Shift+v')
      await expect(page.locator('.ws-note')).toContainText('모양 그림 저장 중 · 저장한 뒤 다시 붙이기')
      const paste = page.getByRole('toolbar', { name: '고른 영역' }).getByRole('button', { name: /^제자리 붙이기/ })
      await expect(paste).toBeDisabled()
      await cutting.resume()
      await expect(paste).toBeEnabled()
      await page.keyboard.press('Control+Shift+v')
      await expect.poll(armPixels).toEqual([LIGHT, LIGHT])
      expect((await stage.readDraft()).history.done).toHaveLength(original.history.done.length + 2)
      await page.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect.poll(hash).toBe(cutHash)
      expect(await armPixels()).toEqual([null, null])
      await page.getByRole('button', { name: '다시 하기', exact: true }).click()
      await expect.poll(armPixels).toEqual([LIGHT, LIGHT])

      const rebuildCuts = async (): Promise<string[] | undefined> => {
        const { layers } = (await stage.readDraft()).document
        return layers[0].kind === 'rig-part' ? layers[0].needsRebuild : undefined
      }
      const edit = page.getByRole('button', { name: '편집', exact: true })
      await edit.click()
      await page.getByRole('menuitem', { name: '이 자세로 다시 만들기' }).click()
      await expect.poll(rebuildCuts).toEqual(['f2'])
      await edit.click()
      await page.getByRole('menuitem', { name: '남은 컷 모두 다시 만들기 · 1컷' }).click()
      await expect.poll(rebuildCuts).toEqual([])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
