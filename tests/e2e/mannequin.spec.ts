import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { Vector3 } from 'three'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { actBodyPlan, listBodyPlans, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, type Library } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinChanges, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { editWords } from '../../src/shared/mannequinHandles'
import { angleFrame, posedBounds, posedModel, screenBounds } from '../../src/shared/mannequinModel'
import { confirmTestStage, runTestRigStage } from '../fixtures/rigCharacter'
import { cameraFrame } from '../../src/renderer/mannequin/mannequinView'
import { DRAG_ORBIT, orbitForHandles } from './mannequinOrbit'
import { toStageScreen } from './stageScreen'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const MOUSE = join(__dirname, '..', '..', 'python', 'tests', 'fixtures', 'mouse_2', 'base.png')

/** A plain standing figure for a new biped when no library copy is given (`move` cells to the right). */
function figure(move = 0): Buffer {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26 + move; x < 38 + move; x++) setPixel(image, x, y, x === 26 + move ? '#14121a' : '#c0602e')
  return encodePng(image)
}

async function withTouch(lib: Library, name: string, partRig: 'biped' | 'quadruped', mannequin: boolean, png: Buffer, bodyPlan?: { id: string; version: number }): Promise<string> {
  const { asset } = await createCharacter(lib.root, { name, request: name, gameId: null, partRig: bodyPlan ? 'custom' : partRig, mannequin, bodyPlan })
  const image = decodePng(png)
  const colors = new Set<string>()
  for (let i = 0; i < image.data.length; i += 4) {
    if (image.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => image.data[i + c].toString(16).padStart(2, '0')).join('')}`)
  }
  const store = new StageStore<PixelDocument>(asset, '04-touch')
  await store.createDraft(pixelDocument(image.width, image.height, [...colors], await asset.blobs.put(png, 'png')), 'human', { inputs: [], startedFrom: null })
  await store.commitVersion('human')
  return asset.meta.assetId
}

async function cameraAt(page: Page, model: ReturnType<typeof posedModel>) {
  const box = (await page.locator('.sc-live').boundingBox())!
  const frame = cameraFrame({ ...DRAG_ORBIT, zoom: 1 }, box.width / box.height, posedBounds(model))
  return { box, radius: frame.half * 0.2, screen: (point: Vector3) => {
    const q = point.clone().sub(frame.target)
    const scale = box.height / (2 * frame.half)
    return { x: box.x + box.width / 2 + q.dot(frame.r) * scale, y: box.y + box.height / 2 - q.dot(frame.u) * scale }
  } }
}

async function savedFit(lib: Library, assetId: string): Promise<MannequinFit> {
  const store = new StageStore<PixelDocument>(await openAsset(lib, assetId), MANNEQUIN_STAGE)
  return mannequinLayer((await store.readDraft()).document)!.layer.mannequin
}

/**
 * M15a: the screen no longer types exact values, so a test that needs one to start from saves it as a person's edit
 * (the app reads the draft again and it is one undo step, as a drag would be).
 */
async function setRest(lib: Library, assetId: string, key: string, value: number): Promise<void> {
  const store = new StageStore<PixelDocument>(await openAsset(lib, assetId), MANNEQUIN_STAGE)
  const doc = (await store.readDraft()).document
  const fit = mannequinLayer(doc)!.layer.mannequin
  const edits = [{ path: ['rest', key] as ['rest', string], before: fit.rest[key] ?? null, after: value }]
  await store.applyEdit({ author: 'human', reason: editWords(fit, edits), baseHash: documentHash(doc), changes: mannequinChanges(doc, edits) })
}

test('M10a 모형: 만들기, 부위 고르기, 손잡이와 읽는 값, 범위, 되돌리기, 확정과 다시 열기', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-mannequin-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  const shot = async (page: Page, name: string): Promise<void> => {
    if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
  }
  try {
    const lib = await createLibrary(join(temp, 'lib'), 'M10a 시험')
    // AIXEL_E2E_BIPED: an asset folder of a real library (a migrated biped), copied in; the original is only read.
    const source = process.env.AIXEL_E2E_BIPED
    let biped: string
    if (source) {
      await cp(join(dirname(dirname(source)), 'profiles'), join(lib.root, 'profiles'), { recursive: true })
      await cp(source, join(lib.root, 'assets', basename(source)), { recursive: true })
      biped = basename(source)
    } else {
      biped = await withTouch(lib, '두발 시험', 'biped', false, figure())
      // 옛 두발 리그를 옮기면 픽셀 원본과 모형 없이 손질·관절·부위가 함께 확정돼 있다.
      for (const stageId of ['05-joints', '06-parts']) {
        const target = { root: lib.root, assetId: biped, stageId }
        await runTestRigStage(target, process.env.AIXEL_TEST_PYTHON, '스크립트')
        await confirmTestStage(target)
      }
    }
    const quad = await withTouch(lib, '생쥐 그림 네발', 'quadruped', true, await readFile(MOUSE))
    const quarter = await openAsset(lib, quad)
    quarter.meta.directionSet = 'quarter'
    quarter.meta.directionParts = ['ne', 'sw', 'nw']
    await saveAssetMeta(quarter)
    const side = await withTouch(lib, '옆모습 64', 'biped', true, figure())

    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const bipedName = (await openAsset(lib, biped)).meta.name
      // 자세 PNG 저장: 1x and 4x over the 04 picture, through the save dialog (answered here with a path).
      const savePngs = async (prefix: string): Promise<void> => {
        const out = shots ?? temp
        // U6: the PNG save is in 「더 보기」.
        await page.getByRole('button', { name: /^더 보기/ }).click()
        for (const [name, label] of [[`${prefix}-pose-1x.png`, '자세 PNG 저장 · 1배'], [`${prefix}-pose-4x.png`, '4배']] as const) {
          const file = join(out, name)
          await app.evaluate(({ dialog }, path) => {
            dialog.showSaveDialog = (async () => ({ canceled: false, filePath: path })) as unknown as typeof dialog.showSaveDialog
          }, file)
          await button(label).click()
          await expect(page.locator('.mq-line')).toHaveText(`저장함: ${file}`)
        }
        await page.keyboard.press('Escape')
        await expect(button('4배')).toHaveCount(0)
        const one = decodePng(await readFile(join(out, `${prefix}-pose-1x.png`)))
        const four = decodePng(await readFile(join(out, `${prefix}-pose-4x.png`)))
        expect([four.width, four.height]).toEqual([one.width * 4, one.height * 4])
      }

      // 모형 만들기: a biped without the stage takes it from 04.
      await button(bipedName).click()
      await expect(page.locator('.ed-canvas-area')).toBeVisible()
      await button('보기').click()
      await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
      await page.locator('.strip-box[title="손질"]').click()
      await expect(page.locator('.stage-title h1')).toHaveText('손질')
      await button('모형 단계 더하기').click()
      await expect(page.locator('.strip-box[title="모형"]')).toBeVisible()
      await toStageScreen(page, '모형')
      await shot(page, '01-stage-model-added')
      await button('모형 맞추기').click()
      await expect(page.locator('h1')).toHaveText('모형 맞추기')
      await expect(page.getByRole('region', { name: '검사', exact: true })).not.toContainText('읽는 중')
      // U6: fitting, size, ground, turning and 판 확정 are on screen; the PNG save and the toggles wait in 「더 보기」.
      for (const name of ['손질 그림에 맞추기', '돌리기', '판 확정']) await expect(button(name)).toBeInViewport()
      await expect(button('값 펼치기')).toBeDisabled()
      await expect(button('크기')).toBeHidden()
      const modelPane = page.getByRole('region', { name: '3D 모형', exact: true })
      const picturePane = page.getByRole('region', { name: '손질 그림', exact: true })
      const divider = page.getByRole('separator', { name: '보기 너비' })
      const original = (await modelPane.boundingBox())!.width
      const at = (await divider.boundingBox())!
      await page.mouse.move(at.x + at.width / 2, at.y + 48)
      await page.mouse.down()
      await page.mouse.move(at.x + 52, at.y + 48, { steps: 4 })
      await expect.poll(async () => (await modelPane.boundingBox())!.width).toBeGreaterThan(original)
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await expect.poll(async () => (await modelPane.boundingBox())!.width).toBe(original)
      await divider.press('ArrowLeft')
      await expect.poll(async () => (await modelPane.boundingBox())!.width).toBeLessThan(original)
      await divider.press('ArrowRight')
      await page.getByRole('button', { name: '부위 접기' }).click()
      await expect(page.getByRole('navigation', { name: '부위', exact: true })).toBeHidden()
      await page.getByRole('button', { name: '부위 펼치기' }).click()
      await page.getByRole('navigation', { name: '부위', exact: true }).getByRole('button', { name: '몸 전체' }).click()
      expect((await modelPane.boundingBox())!.width + (await picturePane.boundingBox())!.width).toBeGreaterThanOrEqual(1440 * 0.7)
      for (const name of ['크기', '바닥 기준점']) await expect(button(name)).toBeInViewport()
      await button('값 접기').click()
      await expect(page.locator('.mq-fields')).toBeHidden()
      await button('값 펼치기').click()
      await expect(button('자세 PNG 저장 · 1배')).toHaveCount(0)
      await expect(page.getByRole('group', { name: '몸 틀', exact: true }).getByRole('button', { name: '새 판 받기' })).toBeDisabled()
      await expect(page.getByRole('button', { name: /^관절 점/ })).toHaveCount(0)
      await page.getByRole('button', { name: /^더 보기/ }).click()
      await expect(button('자세 PNG 저장 · 1배')).toBeVisible()
      await expect(page.getByRole('button', { name: /^관절 점/ })).toBeVisible()
      await shot(page, '02b-more-menu')
      await page.keyboard.press('Escape')
      await expect(button('자세 PNG 저장 · 1배')).toHaveCount(0)
      await expect(button('손질 그림에 맞추기')).toBeEnabled()
      await shot(page, '02-editor-opened')
      await orbitForHandles(page)

      // Picking a part keeps the open inspector's width and both view sizes.
      const undoBox = await button('되돌리기').boundingBox()
      const zoomBox = await page.locator('.mq-handles').boundingBox()
      const still = async (): Promise<void> => {
        expect((await button('되돌리기').boundingBox())?.y).toBe(undoBox?.y)
        expect((await page.locator('.mq-handles').boundingBox())?.width).toBe(zoomBox?.width)
      }

      // 부위 고르기
      await page.locator('.mq-part', { hasText: '몸 전체' }).click()
      await button('몸 전체 옮기기').click()
      await page.locator('.mq-part', { hasText: '왼 정강이' }).click()
      await expect(page.locator('.mq-props h2')).toHaveText('왼 정강이')
      await expect(page.locator('.mq-part', { hasText: '왼 정강이' })).toHaveAttribute('aria-pressed', 'true')
      await still()
      await expect(button('몸 비율')).toHaveAttribute('aria-pressed', 'true')
      await button('돌리기').click()
      await shot(page, '03-part-picked')

      // M15a: 값은 숫자 칸이나 밀대 없이 글로 읽고, 범위도 글로 둔다. 바뀐 값은 저장되면 그 줄에 나온다.
      const bend = page.locator('.mq-read', { hasText: '굽히기' })
      await expect(page.locator('.mq-props input')).toHaveCount(0)
      await expect(bend).toContainText('0°')
      await expect(bend).toContainText('0–150°')
      await shot(page, '04a-read-value')
      await setRest(lib, biped, 'leg_l_lo.bend', 40)
      await expect(page.locator('.mq-history')).toContainText('왼 정강이 굽히기 40°')
      await expect(bend).toContainText('40°')
      await shot(page, '04-read-value-saved')

      // 손잡이: the knee's ring dragged far past 150° stops at the end.
      let fit = await savedFit(lib, biped)
      let model = posedModel(fit)
      await button('맞춰 보기').click()
      const { box, screen, radius } = await cameraAt(page, model)
      const knee = model.world.get('leg_l_lo')!
      const ring = (deg: number): Vector3 => new Vector3(0, Math.cos((deg * Math.PI) / 180) * radius, Math.sin((deg * Math.PI) / 180) * radius).applyMatrix4(knee)
      const drag = async (points: Vector3[]): Promise<void> => {
        const first = screen(points[0])
        await page.mouse.move(first.x, first.y)
        await page.mouse.move(first.x + 1, first.y)
        await page.mouse.down()
        for (const p of points.slice(1)) {
          const s = screen(p)
          await page.mouse.move(Math.min(box.x + box.width - 2, Math.max(box.x + 2, s.x)), Math.min(box.y + box.height - 2, Math.max(box.y + 2, s.y)), { steps: 3 })
        }
        await page.mouse.up()
      }
      // A long pull along the ring's tangent: the value runs to one end of 0–150° and stops there.
      const pull = async (sign: 1 | -1, cancel = false): Promise<number> => {
        const from = screen(ring(90))
        const next = screen(ring(90 - sign * 10))
        const len = Math.hypot(next.x - from.x, next.y - from.y)
        const dir = { x: (next.x - from.x) / len, y: (next.y - from.y) / len }
        await page.mouse.move(from.x, from.y)
        await page.mouse.move(from.x + 1, from.y)
        await page.mouse.down()
        for (let i = 1; i <= 30; i++) {
          await page.mouse.move(Math.min(box.x + box.width - 2, Math.max(box.x + 2, from.x + dir.x * i * 20)), Math.min(box.y + box.height - 2, Math.max(box.y + 2, from.y + dir.y * i * 20)))
        }
        if (cancel) await page.keyboard.press('Escape')
        await page.mouse.up()
        await expect(button('되돌리기')).toBeEnabled()
        return (await savedFit(lib, biped)).rest['leg_l_lo.bend']
      }
      expect(await pull(1, true)).toBe(40)
      await expect(bend).toContainText('40°')
      let turned = await pull(1)
      if (turned !== 0 && turned !== 150) turned = await pull(-1)
      expect([0, 150]).toContain(turned)
      await expect(page.locator('.mq-problem')).toContainText('0–150°입니다 · 끝에서 멈춤')
      await shot(page, '05-handle-dragged')

      // 관절 범위: the joint shift handle stops at ±0.15.
      await button('몸 비율').click()
      fit = await savedFit(lib, biped)
      model = posedModel(fit)
      const joint = new Vector3().setFromMatrixPosition(model.world.get('leg_l_lo')!)
      await drag([joint, joint.clone().add(new Vector3(0.1, 0, 0)), joint.clone().add(new Vector3(0.4, 0, 0))])
      await expect.poll(async () => (await savedFit(lib, biped)).joints.leg_l_lo ?? null).not.toBeNull()
      const shift = (await savedFit(lib, biped)).joints.leg_l_lo!
      expect(Math.max(Math.abs(shift.x), Math.abs(shift.y), Math.abs(shift.z))).toBeLessThanOrEqual(0.15)
      await shot(page, '06-joint-range')

      // 되돌리기 takes the shift back.
      await button('되돌리기').click()
      await expect.poll(async () => (await savedFit(lib, biped)).joints.leg_l_lo ?? null).toBeNull()
      await shot(page, '07-undo')

      // 위팔 고리 (리뷰 재현): 기본 보기에서 옆으로 벌리기 100°, 나머지 0°로 두고 벌리기 고리를 15px 끌면 벌리기만 바뀐다.
      await page.locator('.mq-part', { hasText: '왼 위팔' }).click()
      await setRest(lib, biped, 'arm_l_up.spread', 100)
      await expect.poll(async () => (await savedFit(lib, biped)).rest['arm_l_up.spread']).toBe(100)
      await button('옆으로 벌리기').click()
      await expect(page.locator('.mq-ring-label')).toHaveText('옆으로 벌리기 100°')
      await shot(page, '07a-arm-100-before')
      fit = await savedFit(lib, biped)
      model = posedModel(fit)
      const frame = angleFrame(fit, model, fit.rest, 'arm_l_up', 'spread')
      const camera = await cameraAt(page, posedModel({ ...fit, rest: { ...fit.rest, 'arm_l_up.spread': 0, 'leg_l_lo.bend': 40 } }))
      const onRing = (t: number): Vector3 => new Vector3(Math.cos((t * Math.PI) / 180) * camera.radius, Math.sin((t * Math.PI) / 180) * camera.radius, 0).applyMatrix4(frame)
      // The ring point whose tangent shows longest on screen (the ring is not seen edge-on there).
      let best = 0
      let bestLen = -1
      for (let t = 0; t < 360; t += 15) {
        const a = camera.screen(onRing(t))
        const b = camera.screen(onRing(t + 5))
        const len = Math.hypot(b.x - a.x, b.y - a.y)
        if (len > bestLen) [best, bestLen] = [t, len]
      }
      const ringDrag = async (px: number, shiftKey: boolean, during: string): Promise<void> => {
        const a = camera.screen(onRing(best))
        const b = camera.screen(onRing(best + 5))
        const dir = { x: (b.x - a.x) / bestLen, y: (b.y - a.y) / bestLen }
        await page.mouse.move(a.x, a.y)
        await page.mouse.move(a.x + 1, a.y)
        if (shiftKey) await page.keyboard.down('Shift')
        await page.mouse.down()
        await page.mouse.move(a.x + dir.x * px, a.y + dir.y * px, { steps: 5 })
        await expect(page.locator('.mq-ring-label')).toContainText('옆으로 벌리기')
        await shot(page, during)
        await page.mouse.up()
        if (shiftKey) await page.keyboard.up('Shift')
      }
      // M50: the model starts in its 그리기 자세, so the arm is already raised a little; the ring changes 옆으로 벌리기 only.
      const start = (await savedFit(lib, biped)).rest
      await ringDrag(15, false, '07b-arm-ring-dragging')
      await expect.poll(async () => (await savedFit(lib, biped)).rest['arm_l_up.spread']).not.toBe(100)
      const dragged = (await savedFit(lib, biped)).rest
      expect(dragged['arm_l_up.raise'] ?? 0).toBe(start['arm_l_up.raise'] ?? 0)
      expect(dragged['arm_l_up.twist'] ?? 0).toBe(start['arm_l_up.twist'] ?? 0)
      expect(Math.abs(dragged['arm_l_up.spread'] - 100)).toBeLessThan(30)
      await expect(page.locator('.mq-ring-label')).toHaveText(`옆으로 벌리기 ${dragged['arm_l_up.spread']}°`)
      await shot(page, '07c-arm-ring-after')
      // Shift: the value lands on whole 5°.
      await ringDrag(25, true, '07d-arm-ring-shift')
      await expect.poll(async () => (await savedFit(lib, biped)).rest['arm_l_up.spread']).not.toBe(dragged['arm_l_up.spread'])
      const snapped = (await savedFit(lib, biped)).rest
      expect(snapped['arm_l_up.spread'] % 5).toBe(0)
      expect([snapped['arm_l_up.raise'] ?? 0, snapped['arm_l_up.twist'] ?? 0]).toEqual([start['arm_l_up.raise'] ?? 0, start['arm_l_up.twist'] ?? 0])
      // Each drag is one undo step.
      for (const back of [dragged['arm_l_up.spread'], 100, undefined]) {
        await button('되돌리기').click()
        await expect.poll(async () => (await savedFit(lib, biped)).rest['arm_l_up.spread']).toBe(back)
      }

      // 몸 전체: 04에 맞추기, 04 방향, then confirm and read back.
      await page.locator('.mq-part', { hasText: '몸 전체' }).click()
      await button('손질 그림에 맞추기').click()
      await button('손질 그림 방향').click()
      await expect(button('판 확정')).toBeEnabled({ timeout: 10_000 })
      const kept = await savedFit(lib, biped)
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')
      const next = page.getByRole('group', { name: '모형 확정 다음 단계' })
      // 옮긴 리그는 부위가 이미 확정돼 동작을 고를 수 있다.
      await expect(next.getByRole('button', { name: '동작 고르기', exact: true })).toBeVisible()
      await shot(page, '08-confirmed')
      await savePngs('biped')
      await button('단계 화면으로').click()
      await toStageScreen(page, '모형')
      await button('모형 맞추기').click()
      await page.locator('.mq-part', { hasText: '왼 정강이' }).click()
      await expect(bend).toContainText(`${kept.rest['leg_l_lo.bend'] ?? 0}°`)
      const version = await new StageStore<PixelDocument>(await openAsset(lib, biped), MANNEQUIN_STAGE).latestVersion()
      expect(mannequinLayer(version!.document)!.layer.mannequin).toEqual(kept)
      await shot(page, '09-reopened')

      const headerButtons = ['단계 화면으로', '손질 그림에 맞추기', '판 확정'].map(button)
      const positions = () => Promise.all(headerButtons.map((item) => item.boundingBox()))
      for (const width of [1440, 900]) {
        await page.setViewportSize({ width, height: width === 900 ? 720 : 900 })
        await expect(next).toBeVisible()
        const before = await positions()
        const changedBend = kept.rest['leg_l_lo.bend'] === 40 ? 35 : 40
        await setRest(lib, biped, 'leg_l_lo.bend', changedBend)
        await expect(bend).toContainText(`${changedBend}°`)
        await expect(next).toBeHidden()
        await expect.poll(positions).toEqual(before)
        await button('되돌리기').click()
        await expect(next).toBeVisible()
      }

      // 900px 창: no sideways scroll, the fields and 판 확정 stay on screen.
      await page.setViewportSize({ width: 900, height: 720 })
      await expect.poll(() => page.evaluate(() => {
        // The page's root element; the node tsconfig has no DOM types.
        const root = (globalThis as unknown as { document: { documentElement: { scrollWidth: number; clientWidth: number } } }).document.documentElement
        return root.scrollWidth - root.clientWidth
      })).toBeLessThanOrEqual(0)
      for (const box of [await button('판 확정').boundingBox(), await bend.boundingBox()]) {
        expect(box).not.toBeNull()
        expect(box!.x + box!.width).toBeLessThanOrEqual(900)
      }
      await expect(picturePane).toBeHidden()
      await button('손질 그림').click()
      await expect(modelPane).toBeHidden()
      await expect(picturePane).toBeVisible()
      await shot(page, '09b-narrow-900')
      await button('3D 모형').click()
      await expect(modelPane).toBeVisible()
      await page.setViewportSize({ width: 1440, height: 900 })

      // 네발: the mouse picture with the stage chosen at creation.
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await button('생쥐 그림 네발').click()
      await toStageScreen(page, '모형')
      for (const width of [1440, 900]) {
        await page.setViewportSize({ width, height: width === 900 ? 720 : 900 })
        for (const direction of ['오른쪽 위', '왼쪽 아래', '왼쪽 위']) {
          const strip = page.locator(`.strip-box[title="부위(${direction})"] .strong`)
          const name = strip.locator('.strip-direction-name')
          await expect(name).toHaveText(`${direction} 부위`)
          const [labelBox, stripBox] = await Promise.all([name.boundingBox(), strip.boundingBox()])
          expect(labelBox!.x + labelBox!.width).toBeLessThanOrEqual(stripBox!.x + stripBox!.width)
        }
      }
      await page.setViewportSize({ width: 1440, height: 900 })
      await button('모형 맞추기').click()
      await expect(page.locator('.mq-parts')).toContainText('꼬리')
      await button('손질 그림 방향').click()
      await shot(page, '10-quadruped-opened')
      await page.locator('.mq-part', { hasText: '몸 전체' }).click()
      // The model was fitted when the stage began: 04에 맞추기 says so instead of saving nothing.
      await button('손질 그림에 맞추기').click()
      await expect(page.locator('.mq-problem')).toHaveText('손질 그림과 이미 맞음')
      // A pose on the mouse: the tail raised by number, then the PNG pose guide is the same input twice.
      await page.locator('.mq-part', { hasText: '꼬리 1' }).click()
      await setRest(lib, quad, 'tail_1.raise', 30)
      await expect(page.locator('.mq-history')).toContainText('꼬리 1')
      await button('왼옆').click()
      await button('맞춰 보기').click()
      await shot(page, '11-quadruped-posed')

      await savePngs('mouse')
      expect((await savedFit(lib, quad)).template).toBe('quadruped')

      // 캔버스 검사 (리뷰 재현): 64×64 옆모습에서 몸 전체를 앞으로 2 키 옮기면 모형 전체가 캔버스 밖이라 확정을 막는다.
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await button('옆모습 64').click()
      await toStageScreen(page, '모형')
      await button('모형 맞추기').click()
      await page.locator('.mq-part', { hasText: '몸 전체' }).click()
      await page.locator('summary', { hasText: '손질 그림을 보는 방향' }).click()
      await page.locator('.sc-field', { hasText: '바라보는 쪽' }).locator('select').selectOption('e')
      await expect.poll(async () => (await savedFit(lib, side)).view.azimuth).toBe(270)
      const canvasCheck = page.locator('.mq-check', { hasText: '캔버스 안' })
      await setRest(lib, side, 'root.z', 2)
      await expect(canvasCheck).toContainText('막음')
      await expect(canvasCheck).toContainText('모형 전체가 캔버스 밖에 있습니다')
      await expect(button('판 확정')).toBeDisabled()
      await button('맞춰 보기').click()
      await expect(canvasCheck).toBeVisible()
      await shot(page, '12-off-canvas-blocked')
      await button('되돌리기').click()
      await expect(canvasCheck).toHaveCount(0)
      await expect(button('판 확정')).toBeEnabled({ timeout: 10_000 })
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')
      // 부위가 없는 두발은 관절과 부위로 이어진다.
      await expect(next.getByRole('button', { name: '관절' })).toBeVisible()
      await expect(next.getByRole('button', { name: '부위' })).toBeVisible()
      const before = await savedFit(lib, side)

      // 04 v2 (the figure 4 cells to the right): 다시 시작 says what really happens and keeps the fitted values.
      const sideAsset = await openAsset(lib, side)
      const touch = new StageStore<PixelDocument>(sideAsset, '04-touch')
      const doc = pixelDocument(64, 64, ['#c0602e', '#14121a'], await sideAsset.blobs.put(figure(4), 'png'))
      const current = await touch.readDraft().catch(() => null)
      if (current) await touch.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, current)
      else await touch.createDraft(doc, 'human', { inputs: [], startedFrom: null })
      await touch.commitVersion('human')
      await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
      await button('옆모습 64').click()
      await toStageScreen(page, '모형')
      const restart = page.locator('.choice', { hasText: '다시 시작' })
      await expect(restart).toContainText('모형에서 맞춘 값 유지')
      await expect(restart).toContainText('「손질 그림에 맞추기」')
      await shot(page, '13-restart-offered')
      await restart.click()
      await button('모형 맞추기').click()
      await expect(page.getByRole('region', { name: '검사', exact: true })).not.toContainText('읽는 중')
      expect(await savedFit(lib, side)).toEqual(before)
      await shot(page, '14-restart-opened')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('R10 · W70m 모형 단계의 겹쳐 보기, 검사 값과 체형 편집', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w70m-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '모형 시험')
    const assetId = await withTouch(lib, '두발 모형', 'biped', true, figure())
    const model = new StageStore<PixelDocument>(await openAsset(lib, assetId), MANNEQUIN_STAGE)
    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('두발 모형').click()
      await toStageScreen(page, '모형')
      const opacity = page.getByRole('slider', { name: '모형', exact: true })
      const guide = page.locator('.pic-model-guide')
      await expect(opacity).toHaveValue('50', { timeout: 3000 })
      const plain = await guide.locator('..').locator('img').first().getAttribute('src')
      await opacity.fill('0')
      await expect(guide).toHaveCSS('opacity', '0')
      await opacity.fill('100')
      await expect(guide).toHaveCSS('opacity', '1')
      await expect(guide.locator('..').locator('img').first()).toHaveAttribute('src', plain!)
      await expect(page.locator('.pic-summary')).toContainText(/손질 1판과 다른 모형 그림 칸 [1-9][\d,]*개/)

      await page.locator('section', { has: page.getByRole('heading', { name: '검사', exact: true }) }).getByRole('button', { name: '펼치기' }).click()
      const notice = page.locator('.check-row', { hasText: '그림 위 모형' })
      await expect(notice).toContainText(/(통과|알림).*손질 그림 위에 있습니다/)
      await expect(page.locator('.check-row', { hasText: '머리 줄' })).toContainText('통과 · 머리 꼭대기가 손질 그림과 같은 줄')
      await expect(page.locator('.check-row', { hasText: '발 줄' })).toContainText('통과 · 발 줄이 손질 그림과 같은 줄')

      await button('모형 맞추기').click()
      const direction = button('손질 그림 방향')
      await expect(direction).toHaveAttribute('aria-pressed', 'true')
      await button('판 확정').click()
      await expect(page.locator('.ed-state')).toHaveText('이미 확정한 판입니다.')
      const confirmed = await model.readVersion(1)
      await button('단계 화면으로').click()
      await expect(page.getByRole('group', { name: '비교 방식' })).toBeHidden()
      await expect(opacity).toBeVisible()
      await button('모형 맞추기').click()
      await expect(direction).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('navigation', { name: '부위', exact: true }).getByRole('button', { name: '몸 전체' }).click()
      const pictureCanvas = page.locator('.mq-overlay-large canvas.mq-pixel:not(.mq-guide)').first()
      await expect.poll(() => pictureCanvas.evaluate((canvas: HTMLCanvasElement) => {
        const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
        return pixels.some((r, i) => i % 4 === 0 && r === 192 && pixels[i + 1] === 96 && pixels[i + 2] === 46 && pixels[i + 3] === 255)
      })).toBe(true)
      for (const [name, key, dy] of [['크기', 'scale', -44], ['바닥 기준점', 'ground', 65]] as const) {
        const handle = button(name)
        const box = (await handle.boundingBox())!
        const frame = page.locator('.mq-overlay-large .mq-handles')
        const size = await frame.getAttribute('style')
        const before = await savedFit(lib, assetId)
        const x = box.x + box.width / 2, y = box.y + box.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 6, y + dy)
        const after = await handle.getAttribute('style')
        await expect(frame).toHaveAttribute('style', size!)
        await handle.evaluate((element, point) => {
          for (let i = 0; i < 4; i++) element.dispatchEvent(new PointerEvent('pointermove', { ...point, pointerId: 1, bubbles: true }))
        }, { clientX: x + 6, clientY: y + dy })
        await expect(handle).toHaveAttribute('style', after!)
        await page.mouse.up()
        await expect.poll(async () => (await savedFit(lib, assetId))[key]).not.toEqual(before[key])
        await button('되돌리기').click()
        await expect.poll(() => savedFit(lib, assetId)).toEqual(before)
      }
      const live = await page.locator('.sc-live').boundingBox()
      await expect(page.locator('summary', { hasText: '손질 그림을 보는 방향' })).toBeInViewport()
      const body = page.locator('summary', { hasText: '체형' })
      await expect(body).toBeInViewport()
      await body.click()
      const longLegs = page.getByRole('group', { name: '다리 길이', exact: true }).getByRole('button', { name: '더 길게', exact: true })
      await button('왼옆').click()
      await expect(direction).toHaveAttribute('aria-pressed', 'false')
      await longLegs.click()
      await expect(page.locator('.mq-history')).toContainText('다리 길이 기본 → 더 길게')
      await expect(direction).toHaveAttribute('aria-pressed', 'false')
      expect(await page.locator('.sc-live').boundingBox()).toEqual(live)

      const move = await button('몸 전체 옮기기').boundingBox()
      await page.locator('.mq-part', { hasText: '왼 정강이' }).click()
      const moveJoint = button('몸 비율')
      expect((await moveJoint.boundingBox())?.y).toBe(move?.y)
      await moveJoint.click()
      await expect(page.locator('.sc-view-label')).toContainText('몸 비율 · 관절 기준 위치와 몸 비율 변경')
      await page.locator('.mq-part', { hasText: '왼 허벅지' }).click()
      await expect(moveJoint).toHaveAttribute('aria-pressed', 'false')
      await button('자세 옮기기').click()
      await page.locator('.mq-part', { hasText: '왼 정강이' }).click()
      await expect(page.locator('.sc-view-label')).toContainText('자세 옮기기 · 관절 자리는 그대로')
      const partButton = page.getByRole('navigation', { name: '부위', exact: true }).getByRole('button').nth(1)
      expect((await partButton.boundingBox())?.height).toBeGreaterThanOrEqual(36)

      await expect(page.locator('.mq-overlay-large')).toBeVisible()
      await expect(page.getByLabel('손질 그림과 모형 1배')).toBeVisible()
      const selectedJoint = page.getByRole('button', { name: '왼 정강이 관절 끌기', exact: true })
      await expect(selectedJoint).toBeVisible()
      const jointBox = (await selectedJoint.boundingBox())!
      const jointStart = await savedFit(lib, assetId)
      await page.mouse.move(jointBox.x + jointBox.width / 2, jointBox.y + jointBox.height / 2)
      await page.mouse.down()
      await page.mouse.move(jointBox.x + 20, jointBox.y - 17, { steps: 5 })
      expect(await savedFit(lib, assetId)).toEqual(jointStart)
      await page.mouse.up()
      await expect.poll(async () => (await savedFit(lib, assetId)).rest).not.toEqual(jointStart.rest)
      expect((await savedFit(lib, assetId)).joints).toEqual(jointStart.joints)
      await button('되돌리기').click()
      await expect.poll(async () => (await savedFit(lib, assetId)).rest).toEqual(jointStart.rest)
      await page.setViewportSize({ width: 900, height: 900 })
      for (const name of ['손질 그림 방향', '앞', '왼옆', '위']) {
        const preset = button(name)
        await preset.scrollIntoViewIfNeeded()
        await expect(preset).toBeInViewport({ ratio: 1 })
        await preset.click()
      }
      await direction.click()
      await expect(direction).toHaveAttribute('aria-pressed', 'true')
      await page.setViewportSize({ width: 1440, height: 900 })

      await button('단계 화면으로').click()
      const draft = page.locator('.ver-static')
      await expect(draft).toContainText('마지막 편집 · 다리 길이 기본 → 더 길게')
      await expect(draft).not.toContainText('고친 칸')
      expect((await savedFit(lib, assetId)).body).not.toEqual(mannequinLayer(confirmed.document)?.layer.mannequin.body)
      expect(await model.readVersion(1)).toEqual(confirmed)
      await button('밀어 보기').click()
      await expect(button('밀어 보기')).toHaveAttribute('aria-pressed', 'true')
      await button('겹쳐 보기').click()
      await expect(page.getByRole('slider', { name: '위 그림' })).toHaveValue('50')
      await button('겹쳐 보기').click()
      await expect(opacity).toBeVisible()

      await button('모형 맞추기').click()
      const pixelPanel = (await page.locator('.mq-overlay-large').boundingBox())!
      await setRest(lib, assetId, 'arm_l_up.spread', 90)
      // 틀의 너비는 그대로일 수 있으니, 앱이 바뀐 작업본을 다시 읽은 것은 되돌리기 글로 기다립니다.
      await expect(page.locator('.mq-history')).toContainText('왼 위팔')
      const frameFit = await savedFit(lib, assetId)
      const bounds = screenBounds(frameFit, posedModel(frameFit))
      const frameWidth = Math.max(38, Math.ceil(bounds.right) + 1) - Math.min(26, Math.floor(bounds.left) - 1)
      const frameHeight = Math.max(60, Math.ceil(bounds.bottom) + 1) - Math.min(8, Math.floor(bounds.top) - 1)
      expect(frameWidth).toBeGreaterThan(12)
      const zoom = Math.max(1, Math.floor(Math.min(pixelPanel.width / frameWidth, pixelPanel.height / frameHeight)))
      await expect.poll(async () => (await page.locator('.mq-handles').boundingBox())?.width).toBe(frameWidth * zoom)
      expect((await page.locator('.mq-handles').boundingBox())?.height).toBe(frameHeight * zoom)
      const shots = process.env.AIXEL_E2E_SHOTS
      if (shots) await page.screenshot({ path: join(shots, '13-overlay-joint.png'), scale: 'css' })
      await button('자세 옮기기').click()
      await page.locator('.mq-part', { hasText: '왼 정강이' }).click()
      await expect(selectedJoint).toBeVisible()
      if (shots) await page.screenshot({ path: join(shots, 'mannequin.png'), scale: 'css' })
      const exitBox = (await selectedJoint.boundingBox())!
      const beforeExit = await savedFit(lib, assetId)
      await page.mouse.move(exitBox.x + exitBox.width / 2, exitBox.y + exitBox.height / 2)
      await page.mouse.down()
      // Hold the next animation frame until after navigation. Pointerup must still save.
      await page.evaluate(() => { window.requestAnimationFrame = () => 1 })
      await page.mouse.move(exitBox.x + 20, exitBox.y - 17)
      await page.mouse.up()
      expect(await savedFit(lib, assetId)).toEqual(beforeExit)
      await button('단계 화면으로').evaluate((element: HTMLButtonElement) => element.click())
      await expect.poll(async () => (await savedFit(lib, assetId)).rest).not.toEqual(beforeExit.rest)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('W77 axe · 부위를 고른 채 몸 틀 새 판 받기와 사본 만들기', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w77axe-body-plan-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '몸 틀 시험')
    const original = (await listBodyPlans(lib)).items.find(({ id, builtIn }) => builtIn && id === 'humanoid')
    if (!original || original.version == null) throw new Error('확정된 두발 몸 틀이 없습니다')
    const id = await startBodyPlan(lib, { plan: { id: original.id, version: original.version } }, '시험 틀')
    let plan = await openBodyPlan(lib, id)
    plan = await actBodyPlan(lib, id, { type: 'confirm', hash: plan.hash })
    const assetId = await withTouch(lib, '시험 사람', 'biped', true, figure(), { id, version: 1 })
    plan = await actBodyPlan(lib, id, { type: 'edit', hash: plan.hash, edit: { type: 'label', label: '시험 새 틀' } })
    await actBodyPlan(lib, id, { type: 'confirm', hash: plan.hash })

    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'electron')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('시험 사람').click()
      await toStageScreen(page, '모형')
      await button('모형 맞추기').click()
      const part = page.getByRole('navigation', { name: '부위', exact: true }).getByRole('button', { name: '왼 정강이', exact: true })
      await part.click()
      const panel = page.getByRole('group', { name: '몸 틀', exact: true })
      const more = page.getByRole('button', { name: /^더 보기/ })
      const menu = page.getByRole('group', { name: '몸 틀 바꾸기' })

      await expect(panel).toContainText('시험 틀 1판 · 몸 틀 2판 있음')
      await expect(panel.getByRole('button', { name: '새 판 받기' })).toBeEnabled()
      await more.click()
      await menu.getByRole('button', { name: '새 판 받기' }).click()
      await expect(panel).toContainText('시험 새 틀 2판 · 최신 판')
      await expect(panel).toContainText('몸 틀 바꿈 · 확정하면 관절·부위 다시 확인')
      await page.keyboard.press('Escape')
      await button('되돌리기').click()
      await expect(panel).toContainText('시험 틀 1판 · 몸 틀 2판 있음')
      await button('다시 하기').click()
      await expect(panel).toContainText('시험 새 틀 2판 · 최신 판')

      await more.click()
      await menu.getByRole('button', { name: '이 캐릭터용 몸 틀 만들기' }).click()
      await expect(panel).toContainText('시험 사람 몸 1판')
      const next = panel.getByText('이 캐릭터용 몸 틀 만듦 · 몸 틀 열기 → 판 확정 → 새 판 받기')
      await expect(next).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(next).toBeVisible()
      await expect(part).toHaveAttribute('aria-pressed', 'true')
      const copy = (await listBodyPlans(lib)).items.find(({ label }) => label === '시험 사람 몸')
      expect(copy?.id).toBeTruthy()
      const fit = await savedFit(lib, assetId)
      expect(fit.template).toBe(copy?.id)
      expect(fit.templateVersion).toBe(1)
      expect((await openBodyPlan(lib, id)).version).toBe(2)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
