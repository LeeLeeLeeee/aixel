import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createMotion, readMotion } from '../../src/core/stages/motions'

// M23 D pin: where a cell edit goes (the chosen layer, the chosen part's shape in this cut, or a refusal) for the
// pencil, area actions (fill, move, drag, paste, cut, dither), the fill tool and 외곽선 그리기, on a plain layer, a
// locked layer, no editable layer, and a rig part placed / not placed / pushed past its shape. Each step records the
// editor's message line, the draft's document hash, how many edits the draft holds and the last edit's reason;
// the record (editorPaintRecord.json) was written before the refactor. AIXEL_SNAPSHOT_WRITE=1 writes it again.

const DARK = '#14121a'
const RED = '#c0602e'
const LIGHT = '#f0c09a'
const RECORD = resolve('tests/e2e/editorPaintRecord.json')

interface Step { msg: string; hash: string; edits: number; reason: string | null }
type Record = { [step: string]: Step }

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

/** An 8×8 picture: a red 2×2 block less one cell, and a dark dot. */
async function plainAsset(lib: Library, temp: string, name: string): Promise<StageStore<PixelDocument>> {
  const png = join(temp, `${name}.png`)
  const image = blankImage(8, 8)
  setPixel(image, 2, 2, RED)
  setPixel(image, 3, 2, RED)
  setPixel(image, 2, 3, RED)
  setPixel(image, 5, 5, DARK)
  await writeFile(png, encodePng(image))
  const { assetId } = await importPicture(lib, png, { name, palette: [DARK, RED, LIGHT] })
  return new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
}

/** Puts a reference layer (locked in the editor) on top. */
async function addReference(stage: StageStore<PixelDocument>): Promise<void> {
  const { document: doc } = await stage.readDraft()
  const picture = blankImage(8, 8)
  setPixel(picture, 1, 1, LIGHT)
  const ref = { id: 'ref', name: '밑그림', kind: 'reference' as const, visible: true, image: await stage.asset.blobs.put(encodePng(picture), 'png'), x: 0, y: 0 }
  const after = [...doc.layers, ref]
  await stage.applyEdit({ author: 'tool:test', reason: '시험 밑그림', baseHash: documentHash(doc), changes: [{ type: 'value', path: ['layers'], before: doc.layers as never, after: after as never }] })
}

async function launch(lib: Library, temp: string, open: (page: Page) => Promise<void>, steps: (page: Page, at: (x: number, y: number) => [number, number], step: (name: string) => Promise<void>) => Promise<void>, stage: StageStore<PixelDocument>, record: Record, saved: Record | null): Promise<void> {
  const userData = join(temp, `user-${Object.keys(record).length}`)
  await mkdir(userData)
  await writeClassicSettings(userData)
  const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
  try {
    const page = await app.firstWindow()
    page.setDefaultTimeout(6000)
    await page.setViewportSize({ width: 1440, height: 900 })
    await open(page)
    const box = await page.locator('.ed-hit').boundingBox()
    if (!box) throw new Error('no canvas')
    const zoom = Number.parseInt(await page.locator('.ed-zoom span').innerText(), 10)
    const at = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
    const read = async (): Promise<Step> => {
      const draft = await stage.readDraft()
      const last = draft.history.done.at(-1)
      return {
        msg: (await page.locator('.ed-msg').innerText()).trim(),
        hash: documentHash(draft.document),
        edits: draft.history.done.length,
        reason: last ? (await stage.readEdit(last)).reason ?? null : null
      }
    }
    const step = async (name: string): Promise<void> => {
      if (name in record) throw new Error(`step ${name} twice`)
      if (!saved) {
        await page.waitForTimeout(1200)
        record[name] = await read()
        return
      }
      const want = saved[name]
      if (!want) throw new Error(`no record for ${name}`)
      await expect.poll(read, { message: name }).toEqual(want)
      record[name] = want
    }
    await steps(page, at, step)
  } finally {
    await app.close()
  }
}

async function drag(page: Page, from: [number, number], to: [number, number]): Promise<void> {
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(...to, { steps: 4 })
  await page.mouse.up()
}

/** Presses the open effect panel's button (외곽선 그리기 그리기, 섞기), or 취소 when it would change nothing. */
async function applyPanel(page: Page): Promise<void> {
  const apply = page.locator('.ed-fx-apply')
  if (!await apply.isVisible().catch(() => false)) return
  if (await apply.isEnabled()) await apply.click()
  else await page.locator('.ed-fx-cancel').click()
}

async function finish(page: Page): Promise<void> {
  await page.getByRole('button', { name: '외곽선 그리기', exact: true }).click()
  await page.waitForTimeout(200)
  await applyPanel(page)
}

async function dither(page: Page): Promise<void> {
  await page.getByRole('toolbar', { name: '고른 영역' }).getByRole('button', { name: /^섞기/ }).click()
  await page.waitForTimeout(200)
  await applyPanel(page)
}

test('칸 편집이 가는 곳: 보통 레이어, 잠긴 레이어, 리그 부위', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m23d-pin-'))
  const write = !!process.env.AIXEL_SNAPSHOT_WRITE
  const saved = write ? null : JSON.parse(await readFile(RECORD, 'utf8')) as Record
  const record: Record = {}
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const plain = await plainAsset(lib, temp, '보통 그림')
    await addReference(plain)

    // The rig: a motion stage with two cuts; the arm is placed in the first only.
    const png = join(temp, 'rig.png')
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
    const rigStage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
    const { source } = await readMotion(rigStage)
    const twoCuts: PixelDocument = {
      ...doc,
      frames: [{ id: 'f1', durationMs: 100 }, { id: 'f2', durationMs: 100 }],
      layers: [{ ...layer, frames: { f1: layer.frames.f1, f2: layer.frames.f1.filter((p) => p.partId !== 'arm_near_up') } }]
    }
    await rigStage.createDraft(twoCuts, 'tool:test', { inputs: [source], startedFrom: source })

    const openTouch = (name: string) => async (page: Page): Promise<void> => {
      await page.getByRole('button', { name, exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기' }).click()
      await expect(page.locator('.ed-hit')).toBeVisible()
    }

    await launch(lib, temp, openTouch('보통 그림'), async (page, at, step) => {
      await page.keyboard.press('b')
      await drag(page, at(5, 1), at(6, 1))
      await step('plain-pencil')
      await finish(page)
      await step('plain-finish')
      await page.getByRole('button', { name: LIGHT, exact: true }).click()
      await page.keyboard.press('m')
      await drag(page, at(2, 2), at(3, 3))
      await page.keyboard.press('Shift+F')
      await step('plain-area-fill')
      await drag(page, at(2, 2), at(3, 3))
      await step('plain-area-drag')
      await page.keyboard.press('ArrowLeft')
      await step('plain-area-arrow')
      await page.keyboard.press('ControlOrMeta+c')
      await page.mouse.move(...at(0, 6))
      await page.keyboard.press('ControlOrMeta+v')
      await step('plain-paste')
      await page.keyboard.press('ControlOrMeta+x')
      await step('plain-cut')
      await page.keyboard.press('Escape')
      await page.keyboard.press('ArrowRight')
      await step('plain-whole-arrow')
      await page.keyboard.press('g')
      await page.mouse.click(...at(0, 0))
      await step('plain-fill-tool')
      await page.getByRole('button', { name: RED, exact: true }).click()
      await page.keyboard.press('r')
      await page.mouse.click(...at(0, 0))
      await step('plain-swap-tool')
      await page.keyboard.press('m')
      await drag(page, at(0, 0), at(7, 7))
      await dither(page)
      await step('plain-dither')

      await page.getByRole('button', { name: '밑그림', exact: true }).click()
      await page.keyboard.press('b')
      await drag(page, at(1, 4), at(2, 4))
      await step('locked-pencil')
      await page.keyboard.press('e')
      await drag(page, at(1, 1), at(1, 2))
      await step('locked-eraser')
      await page.keyboard.press('m')
      await drag(page, at(0, 0), at(3, 3))
      await page.keyboard.press('Shift+F')
      await step('locked-area-fill')
      await page.keyboard.press('ArrowDown')
      await step('locked-area-arrow')
      await page.keyboard.press('ControlOrMeta+v')
      await step('locked-paste')
      await page.keyboard.press('Escape')
      await page.keyboard.press('ArrowDown')
      await step('locked-whole-arrow')
      await page.keyboard.press('g')
      await page.mouse.click(...at(4, 4))
      await step('locked-fill-tool')
      await finish(page)
      await step('locked-finish')
    }, plain, record, saved)

    await launch(lib, temp, async (page) => {
      await page.getByRole('button', { name: '리그 시험', exact: true }).click()
      await page.getByRole('button', { name: /부위/ }).first().click()
      await page.getByRole('button', { name: '동작', exact: true }).click()
      await page.getByRole('button', { name: '팔 걷기', exact: false }).first().click()
      await page.getByRole('button', { name: '편집기에서 손질', exact: true }).click()
      await expect(page.locator('.ed-title')).toBeVisible()
    }, async (page, at, step) => {
      // The first part (몸통) is chosen when the editor opens.
      await page.keyboard.press('b')
      await drag(page, at(4, 1), at(4, 2))
      await step('rig-torso-pencil-off-shape')
      await page.keyboard.press('m')
      await drag(page, at(1, 1), at(2, 2))
      await page.keyboard.press('Shift+F')
      await step('rig-torso-area-fill')
      await page.keyboard.press('Escape')
      await finish(page)
      await step('rig-torso-finish')
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: '부위 고르기', exact: true }).click()
      await page.mouse.click(...at(2, 2))
      // (2, 2) holds the arm's joint handles, which take a drag; the pencil goes on (2, 3).
      await page.keyboard.press('b')
      await page.mouse.click(...at(2, 3))
      await step('rig-arm-pencil')
      await page.keyboard.press('e')
      await page.mouse.click(...at(2, 3))
      await step('rig-arm-eraser')
      await page.getByRole('button', { name: RED, exact: true }).click()
      await page.keyboard.press('m')
      await drag(page, at(2, 2), at(2, 3))
      await page.keyboard.press('Shift+F')
      await step('rig-arm-area-fill')
      // The draft can be on disk before the saved rig cells reach the editor.
      const cursor = page.locator('.ed-cursor')
      const filledCell = `픽셀 (2, 3) · ${RED}`
      await expect(cursor).toHaveText(filledCell)
      await page.keyboard.press('ArrowRight')
      await step('rig-arm-area-off-shape')
      await page.keyboard.press('ControlOrMeta+x')
      await step('rig-arm-cut')
      await expect(cursor).not.toHaveText(filledCell)
      await page.keyboard.press('ControlOrMeta+Shift+v')
      await step('rig-arm-paste-in-place')
      await expect(cursor).toHaveText(filledCell)
      await page.keyboard.press('Escape')
      await page.keyboard.press('ArrowDown')
      await step('rig-arm-whole-arrow')
      await finish(page)
      await step('rig-arm-finish')
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: '부위 고르기', exact: true }).click()
      await page.mouse.click(...at(1, 1))
      await page.keyboard.press('m')
      await drag(page, at(1, 1), at(1, 1))
      await drag(page, at(1, 1), at(2, 1))
      await step('rig-torso-area-drag')
      await expect(page.locator('.ed-history-row')).toHaveCount(record['rig-torso-area-drag'].edits)
      // Review: with an area chosen, an arrow moves only that area of the part; with none, the rig layer refuses it.
      await page.keyboard.press('ArrowLeft')
      await step('rig-torso-area-arrow')
      await page.keyboard.press('Escape')
      await page.keyboard.press('ArrowLeft')
      await step('rig-torso-whole-arrow')
      await page.keyboard.press('Escape')

      await page.getByRole('button', { name: '부위 고르기', exact: true }).click()
      await page.mouse.click(...at(2, 2))
      await page.keyboard.press('.')
      await expect(page.locator('.ed-cut-chip')).toContainText('컷 2')
      await page.keyboard.press('b')
      await drag(page, at(4, 4), at(4, 5))
      await step('rig-arm-unplaced-pencil')
      await page.keyboard.press('m')
      await drag(page, at(2, 2), at(2, 3))
      await page.keyboard.press('Shift+F')
      await step('rig-arm-unplaced-area')
      await page.keyboard.press('Escape')
      await finish(page)
      await step('rig-arm-unplaced-finish')
    }, rigStage, record, saved)

    if (write) await writeFile(RECORD, `${JSON.stringify(record, null, 2)}\n`)
    else expect(Object.keys(record)).toEqual(Object.keys(saved ?? {}))
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
