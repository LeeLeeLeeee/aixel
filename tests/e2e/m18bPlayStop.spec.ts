// M18b 리뷰 중간 1: 부위 문서를 재생하는 동안 그림을 누르면 어떤 도구든 재생만 멈춘다. 「칸 옮기기」로 다른 부위의 칸을
// 눌러도 그 칸은 옮겨지지 않는다(누르기부터 떼기까지가 멈추기 한 번).
import { _electron as electron, expect, test } from '@playwright/test'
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


test('M18b 리뷰 1: 재생 중 그림 누르기는 칸 옮기기 도구여도 재생만 멈춤', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m18b-rig-'))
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
    layer.frames.f2 = JSON.parse(JSON.stringify(layer.frames.f1))
    const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 500 }, {id: 'f2', durationMs: 500}], tags: [], layers: [layer] }
    const stage = new StageStore<PixelDocument>(asset, '06-parts')
    await stage.createDraft(doc, 'tool:test')
    const userData = join(temp, 'user')
    await mkdir(userData)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('button', { name: '리그 시험', exact: true }).click()
      await page.getByRole('button', { name: /06 부위|부위 단계/ }).first().click()
      await page.getByRole('button', { name: /^(직접 고치기|편집기에서 손질)$/ }).first().click()
      await expect(page.locator('.ed-hit')).toBeVisible()
      const hit = page.locator('.ed-hit')
      const box = await hit.boundingBox()
      if (!box) throw new Error('no canvas')
      const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
      const at = (x: number, y: number): [number, number] => [box.x + (x + .5)*zoom, box.y + (y + .5)*zoom]
      await page.getByRole('button', { name: '부위 고르기', exact: true }).click()
      await page.mouse.click(...at(2,2))
      await page.getByRole('button', { name: '칸 옮기기', exact: true }).click()
      const beforeDocument = (await stage.readDraft()).document
      const before = documentHash(beforeDocument)
      await page.locator('.ed-bar').getByRole('button', {name:'재생',exact:true}).click()
      await expect(page.locator('.ed-cut-chip')).toContainText('재생 중')
      await page.mouse.click(...at(1,2))
      await expect(page.locator('.ed-cut-chip')).not.toContainText('재생 중')
      await page.waitForTimeout(800)
      expect(documentHash((await stage.readDraft()).document), '재생을 멈춘 누르기는 칸을 옮기지 않아야 합니다').toBe(before)
      const shots = process.env.AIXEL_E2E_SHOTS
      if (shots) {
        await mkdir(shots, { recursive: true })
        await page.screenshot({ path: join(shots, 'm18b-play-stop-rig.png') })
      }
      // Once stopped, the same press moves the cell as before.
      await page.mouse.click(...at(1,2))
      await expect.poll(async () => documentHash((await stage.readDraft()).document)).not.toBe(before)
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})
