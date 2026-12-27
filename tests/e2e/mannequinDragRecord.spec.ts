import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Matrix4, Vector3 } from 'three'
import { openAsset } from '../../src/core/asset'
import { createLibrary, type Library } from '../../src/core/library'
import { addLibraryMotion, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinChanges, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { motionPose } from '../../src/shared/bodyMotion'
import { DIRECTION_AZIMUTH, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { editWords } from '../../src/shared/mannequinHandles'
import { angleFrame, parentFrame, posedBounds, posedModel, type PosedModel } from '../../src/shared/mannequinModel'
import { previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import { cameraFrame } from '../../src/renderer/mannequin/mannequinView'
import { DRAG_ORBIT, orbitForHandles } from './mannequinOrbit'
import { toStageScreen } from './stageScreen'
import { typeOn } from './typeValue'

// M23 A pin: what dragging the 3D handles saves in the 모형 editor and the 모형 동작 editor, the selection and warnings,
// and the 1x and zoomed pixel previews beside it, recorded before the refactor (mannequinDragRecord.json).
// AIXEL_SNAPSHOT_WRITE=1 writes the record again. M29 wrote it again for the 모형 editor's band round the canvas: only
// its 1x and zoomed previews changed (64→80 and 256→240 for the 64×64 canvas), not the saved values or the words.
// Review A-1: the two editors build a drag on different values. The 모형 editor builds on the fit it shows now (its
// preview, once the drag has moved); the 동작 editor on the pose taken when the drag began, which for a motion with
// rootYCells is the root height already turned from cells into 키 units. model-ring-outside-edit holds what that
// gives today (an edit saved from outside while the ring is held is put back by the drag's save), as it is, not as wanted.
// W111 uses the fitted 3D camera and records the current pixel previews.
// M23 fix: a rootYCells key's root.y goes back into cells once when a drag saves (it used to shrink on every drag);
// the motion-* and floor-root* steps were recorded again after that fix, the plain-* steps hold as before it.

const RECORD = resolve('tests/e2e/mannequinDragRecord.json')

type Step = Record<string, unknown>
type Record_ = { [step: string]: Step }

function figure(): Buffer {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, x === 26 ? '#14121a' : '#c0602e')
  return encodePng(image)
}

async function withModelStage(lib: Library): Promise<string> {
  const { asset } = await createCharacter(lib.root, { name: '모형 시험', request: '모형 시험', gameId: null, partRig: 'biped', mannequin: true })
  const png = figure()
  const store = new StageStore<PixelDocument>(asset, '04-touch')
  await store.createDraft(pixelDocument(64, 64, ['#14121a', '#c0602e'], await asset.blobs.put(png, 'png')), 'human', { inputs: [], startedFrom: null })
  await store.commitVersion('human')
  await openStage({ root: lib.root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE })
  return asset.meta.assetId
}

async function savedFit(lib: Library, assetId: string): Promise<MannequinFit> {
  const store = new StageStore<PixelDocument>(await openAsset(lib, assetId), MANNEQUIN_STAGE)
  return mannequinLayer((await store.readDraft()).document)!.layer.mannequin
}

async function setRest(lib: Library, assetId: string, key: string, value: number): Promise<void> {
  const store = new StageStore<PixelDocument>(await openAsset(lib, assetId), MANNEQUIN_STAGE)
  const doc = (await store.readDraft()).document
  const fit = mannequinLayer(doc)!.layer.mannequin
  const edits = [{ path: ['rest', key] as ['rest', string], before: fit.rest[key] ?? null, after: value }]
  await store.applyEdit({ author: 'human', reason: editWords(fit, edits), baseHash: documentHash(doc), changes: mannequinChanges(doc, edits) })
}

async function cameraAt(page: Page, posed: PosedModel) {
  await page.getByRole('button', { name: '맞춰 보기', exact: true }).click()
  const box = await page.locator('.sc-live').boundingBox()
  if (!box) throw new Error('3D 보기가 없습니다')
  const frame = cameraFrame({ ...DRAG_ORBIT, zoom: 1 }, box.width / box.height, posedBounds(posed))
  const scale = box.height / (2 * frame.half)
  return {
    radius: frame.half * 0.2,
    screen: (point: Vector3) => {
      const q = point.clone().sub(frame.target)
      return { x: box.x + box.width / 2 + q.dot(frame.r) * scale, y: box.y + box.height / 2 - q.dot(frame.u) * scale }
    }
  }
}

/** The canvas's size and a hash of its pixels. */
async function canvasPrint(canvas: Locator): Promise<string> {
  return canvas.evaluate((canvas: HTMLCanvasElement) => {
    const data = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data ?? new Uint8ClampedArray()
    let h = 2166136261
    for (let i = 0; i < data.length; i++) h = Math.imul(h ^ data[i], 16777619) >>> 0
    return `${canvas.width}x${canvas.height}:${h.toString(16)}`
  })
}

/** Presses a ring at its point whose tangent shows longest, pulls `px` along it in `steps`, and lets go. */
async function ringDrag(page: Page, posed: PosedModel, frame: Matrix4, px: number, steps: number, held?: () => Promise<void>): Promise<void> {
  const { radius, screen } = await cameraAt(page, posed)
  const onRing = (t: number): Vector3 => new Vector3(Math.cos((t * Math.PI) / 180) * radius, Math.sin((t * Math.PI) / 180) * radius, 0).applyMatrix4(frame)
  let best = 0
  let bestLen = -1
  for (let t = 0; t < 360; t += 15) {
    const a = screen(onRing(t))
    const b = screen(onRing(t + 5))
    const len = Math.hypot(b.x - a.x, b.y - a.y)
    if (len > bestLen) [best, bestLen] = [t, len]
  }
  const a = screen(onRing(best))
  const b = screen(onRing(best + 5))
  const dir = { x: (b.x - a.x) / bestLen, y: (b.y - a.y) / bestLen }
  await page.mouse.move(a.x, a.y)
  await page.mouse.move(a.x + 1, a.y)
  await page.mouse.down()
  if (held) {
    await page.mouse.move(a.x + dir.x * 4, a.y + dir.y * 4, { steps: 2 })
    await held()
  }
  await page.mouse.move(a.x + dir.x * px, a.y + dir.y * px, { steps })
  await page.mouse.up()
}

/** Presses the handle at a model point and drags it by a screen offset. */
async function pointDrag(page: Page, posed: PosedModel, at: Vector3, dx: number, dy: number, steps: number): Promise<void> {
  const { screen } = await cameraAt(page, posed)
  const from = screen(at)
  await page.mouse.move(from.x, from.y)
  await page.mouse.move(from.x + 1, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + dx, from.y + dy, { steps })
  await page.mouse.up()
}

test('3D 손잡이 끌기가 저장하는 값, 안내 글, 픽셀 미리 보기', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m23a-pin-'))
  const write = !!process.env.AIXEL_SNAPSHOT_WRITE
  const saved = write ? null : JSON.parse(await readFile(RECORD, 'utf8')) as Record_
  const record: Record_ = {}
  try {
    const lib = await createLibrary(join(temp, 'lib'), 'M23 A 시험')
    const assetId = await withModelStage(lib)
    await setRest(lib, assetId, 'arm_l_up.spread', 60)
    // A motion that keeps its root height in picture cells: cut 1 holds root.y 1.5 cells and a bent knee.
    const motion: MotionDoc = {
      kind: 'motion', name: '고정 시험 동작', template: 'humanoid', templateVersion: 1,
      cuts: [{ id: 'c1', label: '1', ms: 100 }, { id: 'c2', label: '2', ms: 100 }],
      keys: { c1: { pose: { 'root.y': 1.5, 'leg_l_lo.bend': 30 }, ease: 'linear' } },
      loop: false, rootYCells: true, travel: 0, hit: null
    }
    const { id: motionId } = await addLibraryMotion(lib, 'pin', motion, false, [])
    // The same key without rootYCells (root.y in 키 units), and a rootYCells key with no root height.
    const { id: plainId } = await addLibraryMotion(lib, 'pin-plain', {
      ...motion, name: '칸 없는 동작', rootYCells: undefined, keys: { c1: { pose: { 'root.y': 0.2, 'leg_l_lo.bend': 30 }, ease: 'linear' } }
    }, false, [])
    const { id: floorId } = await addLibraryMotion(lib, 'pin-floor', {
      ...motion, name: '바닥 동작', keys: { c1: { pose: { 'leg_l_lo.bend': 30 }, ease: 'linear' } }
    }, false, [])

    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(8000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const step = async (name: string, read: () => Promise<Step>): Promise<void> => {
        if (name in record) throw new Error(`step ${name} twice`)
        if (!saved) {
          await page.waitForTimeout(1500)
          record[name] = await read()
          return
        }
        const want = saved[name]
        if (!want) throw new Error(`no record for ${name}`)
        await expect.poll(read, { message: name, timeout: 10_000 }).toEqual(want)
        record[name] = want
      }

      // ── 모형 editor ──
      await button('모형 시험').click()
      await toStageScreen(page, '모형')
      await button('모형 맞추기').click()
      await expect(page.locator('h1')).toHaveText('모형 맞추기')
      await button('몸 전체').click()
      const modelRead = async (): Promise<Step> => {
        const fit = await savedFit(lib, assetId)
        return {
          rest: fit.rest, joints: fit.joints,
          problem: await page.locator('.mq-problem').innerText(),
          label: await page.locator('.sc-view-label').innerText(),
          ring: await page.locator('.mq-ring-label').allInnerTexts(),
          one: await canvasPrint(page.getByLabel(/^손질 그림과 모형 1배$/)),
          zoomed: await canvasPrint(page.getByLabel(/^손질 그림과 모형 (?:[2-9]|[1-9][0-9]+)배$/))
        }
      }
      await step('model-open', modelRead)
      await orbitForHandles(page)
      const model = async () => {
        const fit = await savedFit(lib, assetId)
        return { fit, posed: posedModel(fit) }
      }
      const part = (label: string) => page.locator('.mq-part', { hasText: label }).click()

      // Ring past its end (왼 정강이 굽히기 0–150°).
      await part('왼 정강이')
      let { fit, posed } = await model()
      await ringDrag(page, posed, angleFrame(fit, posed, fit.rest, 'leg_l_lo', 'bend'), 1100, 12)
      await step('model-ring-end', modelRead)
      // A short ring pull.
      ;({ fit, posed } = await model())
      await ringDrag(page, posed, angleFrame(fit, posed, fit.rest, 'leg_l_lo', 'bend'), 30, 5)
      await step('model-ring-short', modelRead)
      // Review A-1: an edit saved from outside (왼 정강이 굽히기 70°) while the 왼 위팔 ring is held.
      await part('왼 위팔')
      await button('옆으로 벌리기').click()
      ;({ fit, posed } = await model())
      await ringDrag(page, posed, angleFrame(fit, posed, fit.rest, 'arm_l_up', 'spread'), 40, 6, async () => {
        await setRest(lib, assetId, 'leg_l_lo.bend', 70)
        await expect(page.locator('.mq-history')).toContainText('왼 정강이 굽히기 70°')
      })
      await step('model-ring-outside-edit', modelRead)
      // 관절 옮기기 past ±0.15.
      await part('왼 정강이')
      await button('몸 비율').click()
      ;({ fit, posed } = await model())
      await pointDrag(page, posed, new Vector3().setFromMatrixPosition(posed.world.get('leg_l_lo')!), 160, 10, 8)
      await step('model-joint-end', modelRead)
      // 자세 옮기기 past the part's range.
      await part('왼 위팔')
      await button('자세 옮기기').click()
      ;({ fit, posed } = await model())
      await pointDrag(page, posed, new Vector3().setFromMatrixPosition(posed.world.get('arm_l_up')!), 140, 30, 8)
      await step('model-nudge-end', modelRead)
      // 몸 전체 옮기기 with a long drag, then a short drag back.
      await part('몸 전체')
      await button('몸 전체 옮기기').click()
      ;({ fit, posed } = await model())
      await pointDrag(page, posed, new Vector3().setFromMatrixPosition(parentFrame(fit, posed, fit.rest, null)), 400, -60, 10)
      await step('model-root-end', modelRead)
      ;({ fit, posed } = await model())
      await pointDrag(page, posed, new Vector3().setFromMatrixPosition(parentFrame(fit, posed, fit.rest, null)), -40, 0, 4)
      await step('model-root-short', modelRead)

      // ── 모형 동작 editor ──
      await button('단계 화면으로').click()
      await toStageScreen(page, '모형')
      await button('라이브러리').click()
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await page.locator('.mannequin-card').getByRole('button', { name: '고정 시험 동작', exact: true }).click()
      await expect(page.locator('.ed-title')).toHaveText('내 동작 · 편집기')
      const more = button('더 보기')
      const options = page.getByRole('complementary', { name: '편집 옵션' })
      const guide = options.locator('.pm-guide')
      const guideInset = guide.locator('.mq-pixel-inset canvas')
      const guideMain = guide.locator(':scope > canvas')
      const motionReadOf = (id: string) => async (): Promise<Step> => {
        const doc = (await openLibraryDoc(lib, 'motion', id)).document as MotionDoc
        const selectedCut = await page.getByRole('listitem').and(page.locator('[aria-pressed="true"]')).getAttribute('aria-label')
        const mode = await page.locator('.sc-view-label').innerText()
        const label = [selectedCut, mode].filter(Boolean).join(' · ')
        const ring = (await page.locator('.handle-tag').allInnerTexts()).map((words) => words.replace(/\s+/g, ' '))
        const problem = (await page.locator('.mq-problem').allInnerTexts()).join('')
        await expect(guideInset).toHaveAttribute('aria-label', '가이드 1배')
        await expect(guideMain).toHaveAttribute('aria-label', /^가이드 (?:[2-9]|[1-9][0-9]+)배$/)
        const one = await canvasPrint(guideInset)
        const zoomed = await canvasPrint(guideMain)
        return { keys: doc.keys, problem, label, ring, one, zoomed }
      }
      // 재생 시간 막대(81px)만큼 창을 키워 모형 칸을 기록할 때와 같은 크기로 둔다.
      await page.setViewportSize({ width: 1440, height: 981 })
      await button('몸 전체').click()
      await button('끌 수 있는 곳').click()
      await more.click()
      const motionRead = motionReadOf(motionId)
      await step('motion-open', motionRead)
      const shownModelOf = async (id: string) => {
        const doc = (await openLibraryDoc(lib, 'motion', id)).document as MotionDoc
        const base = previewFit({ template: 'humanoid', templateVersion: 1 }, { azimuth: DIRECTION_AZIMUTH.e ?? 270, elevation: 0 })
        const pose = motionPose(base, doc, 0)
        const fit = { ...base, rest: pose }
        return { fit, posed: posedModel(base, pose, 'floor') }
      }
      const shownModel = () => shownModelOf(motionId)
      await part('왼 정강이')
      // W232: the ring is on the picture. Pulled near, then keyed to the angle the 3D ring's drag had saved, so the
      // saved keys and the previews stay the ones recorded before.
      const knee = button('왼 정강이 굽히기 끌기'), bend = button('왼 정강이 굽히기 직접 적기')
      const angleNow = async (): Promise<number> => Number.parseInt(await bend.innerText(), 10)
      const pull = async (dx: number, dy: number): Promise<void> => {
        const box = (await knee.boundingBox())!
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
        await page.mouse.down()
        await page.mouse.move(box.x + box.width / 2 + dx, box.y + box.height / 2 + dy, { steps: 8 })
        await page.mouse.up()
      }
      const turnKnee = async (to: number): Promise<void> => {
        const before = await angleNow()
        await pull(6, 6)
        await expect.poll(angleNow).not.toBe(before)
        await expect(knee).not.toHaveAttribute('aria-disabled', 'true')
        const from = await angleNow()
        await knee.focus()
        for (let n = 0; n < Math.abs(to - from); n++) {
          await page.keyboard.press(to > from ? 'ArrowRight' : 'ArrowLeft')
          await expect.poll(angleNow).toBe(from + Math.sign(to - from) * (n + 1))
        }
      }
      await turnKnee(16)
      await step('motion-ring', motionRead)
      await typeOn(page, knee, -20)
      await step('motion-ring-end', motionRead)
      await part('왼 위팔')
      await button('자세 옮기기').click()
      ;({ fit, posed } = await shownModel())
      await pointDrag(page, posed, new Vector3().setFromMatrixPosition(posed.world.get('arm_l_up')!), 120, 40, 8)
      await step('motion-part-end', motionRead)
      await part('몸 전체')
      await button('몸 전체 옮기기').click()
      ;({ fit, posed } = await shownModel())
      await pointDrag(page, posed, new Vector3().setFromMatrixPosition(parentFrame(fit, posed, fit.rest, null)), 60, -20, 8)
      await step('motion-root', motionRead)
      ;({ fit, posed } = await shownModel())
      await pointDrag(page, posed, new Vector3().setFromMatrixPosition(parentFrame(fit, posed, fit.rest, null)), 400, -80, 10)
      await step('motion-root-end', motionRead)

      // A motion without rootYCells, and a rootYCells key with no root height: a ring drag, then a root drag.
      for (const [name, prefix, id] of [['칸 없는 동작', 'plain', plainId], ['바닥 동작', 'floor', floorId]] as const) {
        await button('라이브러리').click()
        await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
        await page.locator('.mannequin-card').getByRole('button', { name, exact: true }).click()
        await expect(page.locator('.top .crumb')).toHaveText(name)
        await button('몸 전체').click()
        await more.click()
        await step(`${prefix}-open`, motionReadOf(id))
        await part('왼 정강이')
        await turnKnee(44)
        await step(`${prefix}-ring`, motionReadOf(id))
        await part('몸 전체')
        await button('몸 전체 옮기기').click()
        ;({ fit, posed } = await shownModelOf(id))
        await pointDrag(page, posed, new Vector3().setFromMatrixPosition(parentFrame(fit, posed, fit.rest, null)), 60, -20, 8)
        await step(`${prefix}-root`, motionReadOf(id))
      }
      // Still in 「바닥 동작」 with 몸 전체 옮기기: a short drag down from the 2-cell top lands inside 0–2 cells
      // (recorded after the M23 fix; before it this motion's height was saved in 키 units over the cells).
      ;({ fit, posed } = await shownModelOf(floorId))
      await pointDrag(page, posed, new Vector3().setFromMatrixPosition(parentFrame(fit, posed, fit.rest, null)), 0, 6, 4)
      await step('floor-root-down', motionReadOf(floorId))
    } finally {
      await app.close()
    }
    if (write) await writeFile(RECORD, `${JSON.stringify(record, null, 2)}\n`)
    else expect(Object.keys(record)).toEqual(Object.keys(saved ?? {}))
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
