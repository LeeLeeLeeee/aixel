import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Vector3 } from 'three'
import { createLibrary } from '../../src/core/library'
import { addLibraryMotion, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import { motionGround, motionPose } from '../../src/shared/bodyMotion'
import { bodyMotionDefaults } from '../../src/shared/bodyMotionDefaults'
import { bodyPlanFor } from '../../src/shared/bodyPlan'
import { DIRECTION_AZIMUTH, numberText, partDef } from '../../src/shared/mannequin'
import { angleFrame, cameraFor, parentFrame, posedBounds, posedModel } from '../../src/shared/mannequinModel'
import { cameraFrame } from '../../src/renderer/mannequin/mannequinView'
import { reachPosition } from '../../src/shared/mannequinReach'
import { previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'

// M23 fix review: a handle drag in the 모형 동작 editor saves only the values the person moved. An axis left alone keeps
// the key's value (or stays absent), a rootYCells height stops at 0–2 cells with that range in its words, and the
// automatic wave angles the screen adds are not written into the key.

const ORBIT = { azimuth: 315, elevation: 15 }

async function screenOf(page: Page, p: Vector3, initial: ReturnType<typeof posedModel>): Promise<{ x: number; y: number }> {
  const box = await page.locator('.sc-live').boundingBox()
  if (!box) throw new Error('3D 보기가 없습니다')
  const { r, u, target, half } = cameraFrame({ ...ORBIT, zoom: 1 }, box.width / box.height, posedBounds(initial))
  const q = p.clone().sub(target)
  return { x: box.x + box.width / 2 + (q.dot(r) / (half * box.width / box.height)) * box.width / 2, y: box.y + box.height / 2 - (q.dot(u) / half) * box.height / 2 }
}

/** Presses the model at `from` (its own handle along that axis) and drags it to `to`. */
async function drag(page: Page, from: Vector3, to: Vector3, initial: ReturnType<typeof posedModel>, cancel = false): Promise<void> {
  const a = await screenOf(page, from, initial)
  const b = await screenOf(page, to, initial)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
  if (cancel) {
    await page.keyboard.press('Escape')
    await page.mouse.move(b.x + 12, b.y + 4, { steps: 3 })
  }
  await page.mouse.up()
}

test('동작 손잡이 끌기는 끈 값만 저장한다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-m23fix-key-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), 'M23 고침 시험')
    const motion: MotionDoc = {
      kind: 'motion', name: '칸 높이 동작', template: 'humanoid', templateVersion: 1,
      cuts: [{ id: 'c1', label: '1', ms: 100 }, { id: 'c2', label: '2', ms: 100 }],
      keys: { c1: { pose: { 'root.y': 1.5 }, ease: 'linear' } },
      loop: false, rootYCells: true, travel: 0, hit: null
    }
    const { id: cellsId } = await addLibraryMotion(lib, 'cells', motion, false)
    const { id: noHeightId } = await addLibraryMotion(lib, 'no-height', { ...motion, name: '높이 없는 동작', keys: { c1: { pose: {}, ease: 'linear' } } }, false)
    const swim = bodyMotionDefaults([{ id: 'fish', label: 'fish', version: 1, builtIn: true, problem: null, from: null, parts: 0, confirmed: { label: 'fish', parts: 0 }, broken: [] }])
      .find((entry) => entry.doc.template === 'fish' && entry.doc.name === '헤엄')!.doc
    const { id: swimId } = await addLibraryMotion(lib, 'swim', { ...swim, name: '물결 동작' }, false)

    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1440, height: 900 })
      const read = async (id: string) => (await openLibraryDoc(lib, 'motion', id)).document as MotionDoc
      const keyPose = async (id: string) => (await read(id)).keys.c1.pose
      /** The 몸 전체 move handle where the editor draws it (cut 1, 동쪽 view). */
      const rootAt = async (id: string): Promise<Vector3> => {
        const doc = await read(id)
        const base = previewFit({ template: doc.template, templateVersion: doc.templateVersion }, { azimuth: DIRECTION_AZIMUTH.e ?? 270, elevation: 0 })
        const pose = motionPose(base, doc, 0)
        return new Vector3().setFromMatrixPosition(parentFrame({ ...base, rest: pose }, posedModel(base, pose, doc.ground ?? 'floor'), pose, null))
      }
      const openRootMove = async (name: string) => {
        await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
        await page.locator('.mannequin-card').getByRole('button', { name, exact: true }).click()
        await expect(page.locator('.crumb').filter({ hasText: name })).toHaveText(name)
        await page.locator('.mq-part', { hasText: '몸 전체' }).click()
        await page.getByRole('button', { name: '몸 전체 옮기기', exact: true }).click()
      }
      const modelAt = (doc: MotionDoc) => {
        const fit = previewFit(doc, { azimuth: 270, elevation: 0 })
        return posedModel(fit, motionPose(fit, doc, 0), motionGround(doc))
      }
      const xDrag = async (id: string) => {
        const at = await rootAt(id)
        await drag(page, at.clone().add(new Vector3(0.12, 0, 0)), at.clone().add(new Vector3(0.32, 0, 0)), modelAt(await read(id)))
        await expect.poll(async () => (await keyPose(id))['root.x'] ?? 0).not.toBe(0)
      }

      // ① The X arrow alone: root.y stays 1.5 cells, and a key with no height gets none.
      await openRootMove('칸 높이 동작')
      const start = await rootAt(cellsId)
      await drag(page, start.clone().add(new Vector3(0.12, 0, 0)), start.clone().add(new Vector3(0.32, 0, 0)), modelAt(motion), true)
      expect(await keyPose(cellsId)).toEqual(motion.keys.c1.pose)
      await xDrag(cellsId)
      const movedX = (await keyPose(cellsId))['root.x']
      expect.soft(Object.keys(await keyPose(cellsId)).sort()).toEqual(['root.x', 'root.y'])
      expect.soft((await keyPose(cellsId))['root.y']).toBe(1.5)
      // ③ Down past the floor: 0 cells, in the words of the cell range.
      const at = await rootAt(cellsId)
      await drag(page, at.clone().add(new Vector3(0, 0.12, 0)), at.clone().add(new Vector3(0, -0.15, 0)), modelAt(motion))
      await expect.poll(async () => (await keyPose(cellsId))['root.y']).toBe(0)
      await expect.soft(page.locator('.mq-problem')).toHaveText('바닥에서 띄우기 · 0–2픽셀 · 끝에서 멈춤')

      await page.getByRole('button', { name: '자세·동작', exact: true }).click()
      await openRootMove('높이 없는 동작')
      await xDrag(noHeightId)
      expect((await keyPose(noHeightId))['root.x']).toBeCloseTo(movedX, 2)
      expect.soft(Object.keys(await keyPose(noHeightId))).toEqual(['root.x'])

      // ② A fish 헤엄 key: moving the body leaves the automatic wave angles out of the key.
      await page.getByRole('button', { name: '자세·동작', exact: true }).click()
      await openRootMove('물결 동작')
      const before = await keyPose(swimId)
      await xDrag(swimId)
      const after = await keyPose(swimId)
      expect.soft(Object.keys(after).filter((key) => !key.startsWith('root.')).sort()).toEqual(Object.keys(before).filter((key) => !key.startsWith('root.')).sort())
      for (const key of Object.keys(before)) if (!key.startsWith('root.')) expect.soft(after[key], key).toBe(before[key])
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('동작 고리의 Esc는 끌기를 취소하고, 끌기를 마친 뒤에는 되돌릴 수 있다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-motion-ring-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '고리 시험')
    const angleKey = 'arm_l_up.raise'
    const motion: MotionDoc = {
      kind: 'motion', name: '팔 돌리기', template: 'humanoid', templateVersion: 1,
      cuts: [{ id: 'c1', label: '1', ms: 100 }, { id: 'c2', label: '2', ms: 100 }],
      keys: { c1: { pose: { [angleKey]: -22.5 }, ease: 'linear' } },
      loop: false, travel: 0, hit: null
    }
    const { id } = await addLibraryMotion(lib, 'ring', motion, false)
    const savedAngle = async () => ((await openLibraryDoc(lib, 'motion', id)).document as MotionDoc).keys.c1.pose[angleKey]
    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await page.locator('.mannequin-card').getByRole('button', { name: motion.name, exact: true }).click()
      await page.locator('.mq-part', { hasText: '왼 위팔' }).click()
      const label = page.locator('.mq-ring-label')
      const input = page.getByRole('spinbutton', { name: '앞으로 들기' })
      const undo = page.getByRole('button', { name: '되돌리기', exact: true })
      await expect(label).toHaveText('-22.5°')

      const fit = previewFit({ template: motion.template, templateVersion: motion.templateVersion }, { azimuth: 270, elevation: 0 })
      const pose = motionPose(fit, motion, 0)
      const joint = angleFrame({ ...fit, rest: pose }, posedModel(fit, pose, motionGround(motion)), pose, 'arm_l_up', 'raise')
      const model = posedModel(fit, pose, motionGround(motion))
      const box = (await page.locator('.sc-live').boundingBox())!
      const radius = cameraFrame({ ...ORBIT, zoom: 1 }, box.width / box.height, posedBounds(model)).half * 0.2
      const point = new Vector3(0, radius * Math.cos(0.7), radius * Math.sin(0.7)).applyMatrix4(joint)
      const towardNegative = new Vector3(1, 0, 0).transformDirection(joint).cross(cameraFor(ORBIT).d).normalize()
      const start = await screenOf(page, point, posedModel(fit, pose, motionGround(motion)))
      const end = await screenOf(page, point.clone().addScaledVector(towardNegative, 0.18), posedModel(fit, pose, motionGround(motion)))
      const moveRing = async () => {
        await page.mouse.move(start.x, start.y)
        await page.mouse.down()
        await page.mouse.move(end.x, end.y, { steps: 8 })
        await expect(label).not.toHaveText('-22.5°')
        await expect.poll(async () => `${numberText(Number(await input.inputValue()))}°`).toBe(await label.textContent())
      }

      await moveRing()
      await page.keyboard.press('Escape')
      await expect(label).toHaveText('-22.5°')
      await expect(input).toHaveValue('-22.5')
      await page.mouse.move(start.x, start.y, { steps: 4 })
      await page.mouse.up()
      await expect(undo).toBeDisabled()
      await expect(label).toHaveText('-22.5°')
      expect(await savedAngle()).toBe(-22.5)

      await moveRing()
      await page.mouse.up()
      await expect.poll(savedAngle).toBeLessThan(-22.5)
      await expect(undo).toBeEnabled()
      const canvas = page.getByLabel('3D 모형 보기')
      await expect(canvas).toBeFocused()
      await page.evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'ㅋ', code: 'KeyZ', metaKey: true, bubbles: true, cancelable: true
      }))`)
      await expect.poll(savedAngle).toBe(-22.5)
      await expect(undo).toBeDisabled()

      await input.fill('-40')
      await input.press('Enter')
      await expect.poll(savedAngle).toBe(-40)
      const second = page.getByRole('listitem', { name: '컷 2' })
      await second.click()
      await undo.click()
      await expect.poll(savedAngle).toBe(-22.5)
      await expect(second).toHaveAttribute('aria-pressed', 'true')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('동작 각도 입력은 해당 컷에서만 저장되고, 범위 밖 입력은 판 확정을 막는다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-motion-angle-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '각도 입력 시험')
    const angleKey = 'arm_l_up.raise'
    const motion: MotionDoc = {
      kind: 'motion', name: '두 고정 컷', template: 'humanoid', templateVersion: 1,
      cuts: [{ id: 'c1', label: '1', ms: 100 }, { id: 'c2', label: '2', ms: 100 }],
      keys: { c1: { pose: {}, ease: 'step' }, c2: { pose: {}, ease: 'step' } },
      loop: false, travel: 0, hit: null
    }
    const { id } = await addLibraryMotion(lib, 'angles', motion, false)
    const savedAngle = async (cut: string) => ((await openLibraryDoc(lib, 'motion', id)).document as MotionDoc).keys[cut].pose[angleKey] ?? 0
    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await page.locator('.mannequin-card').getByRole('button', { name: motion.name, exact: true }).click()
      await page.locator('.mq-part', { hasText: '왼 위팔' }).click()
      const angle = page.getByRole('spinbutton', { name: '앞으로 들기' })
      const second = page.getByRole('listitem', { name: '컷 2' })
      const confirm = page.getByRole('button', { name: '판 확정', exact: true })
      await expect(angle).toHaveValue('0')
      await angle.fill('35')
      // Deliver blur and cut selection in one browser task, before the first save can answer.
      await second.evaluate((cut) => {
        const button = cut as HTMLButtonElement
        button.focus()
        button.click()
      })
      await expect(second).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(() => savedAngle('c1')).toBe(35)
      await expect(confirm).toBeEnabled()
      await expect(angle).toHaveValue('0')
      await angle.focus()
      await angle.blur()
      expect(await savedAngle('c2')).toBe(0)

      await angle.fill('999')
      await expect(page.locator('.ed-state')).toHaveText('각도 범위 밖 · Esc')
      await expect(page.locator('.mq-problem')).toHaveText('앞으로 들기 · -60–180° 입력')
      await expect(angle).toHaveAttribute('aria-invalid', 'true')
      await expect(confirm).toBeDisabled()
      await expect(confirm).toHaveAttribute('title', '각도 범위 밖 · Esc')
      await angle.press('Enter')
      await angle.blur()
      await expect(angle).toHaveValue('999')
      await expect(confirm).toBeDisabled()
      expect(await savedAngle('c2')).toBe(0)
      await angle.press('Escape')
      await expect(angle).toHaveValue('0')
      await expect(page.locator('.ed-state')).toHaveText('작업본에 저장됨')
      await expect(confirm).toBeEnabled()

      await angle.fill('999')
      await page.getByRole('listitem', { name: '컷 1' }).click()
      await expect(angle).toHaveValue('35')
      await expect(confirm).toBeEnabled()
      await second.click()
      await expect(angle).toHaveValue('0')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})


test('끝 끌기를 한 번에 되돌리고 몸을 옮겨도 이 컷의 발 위치를 유지한다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-motion-reach-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '관절 끌기 시험')
    const initial = { 'arm_l_up.raise': -20, 'arm_l_lo.bend': 40, 'leg_l_lo.bend': 45 }
    const motion: MotionDoc = {
      kind: 'motion', name: '팔과 발 위치', template: 'humanoid', templateVersion: 1,
      cuts: [{ id: 'c1', label: '1', ms: 100 }, { id: 'c2', label: '2', ms: 100 }],
      keys: { c1: { pose: initial, ease: 'linear' } },
      loop: false, travel: 0, hit: null
    }
    const { id } = await addLibraryMotion(lib, 'reach', motion, false)
    const read = async () => (await openLibraryDoc(lib, 'motion', id)).document as MotionDoc
    const saved = async () => (await read()).keys.c1.pose
    const fit = previewFit(motion, { azimuth: 270, elevation: 0 })
    const foot = (doc: MotionDoc) => reachPosition(posedModel(fit, motionPose(fit, doc, 0), motionGround(doc)), { part: 'foot_l', at: 'tip' })!
    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await page.locator('.mannequin-card').getByRole('button', { name: motion.name, exact: true }).click()
      await page.locator('.mq-part').filter({ hasText: '왼손' }).click()
      const handle = page.getByRole('button', { name: '왼손 끝 끌기' })
      const pull = async () => {
        const box = (await handle.boundingBox())!
        const x = box.x + box.width / 2
        const y = box.y + box.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 26, y - 22, { steps: 4 })
      }
      await expect(handle).toBeVisible()
      const shots = process.env.AIXEL_E2E_SHOTS
      if (shots) await page.screenshot({ path: join(shots, '03-reach-hand.png') })
      await pull()
      expect(await saved()).toEqual(initial)
      await page.keyboard.press('Escape')
      await page.mouse.up()
      expect(await saved()).toEqual(initial)
      await pull()
      await page.mouse.up()
      await expect.poll(saved).not.toEqual(initial)
      expect(Object.keys(await saved()).filter((key) => !(key in initial)).every((key) => /^(arm_l_|hand_l)/.test(key))).toBe(true)
      await page.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect.poll(saved).toEqual(initial)

      await handle.focus()
      await page.keyboard.press('ArrowRight')
      await expect.poll(saved).not.toEqual(initial)
      const oneStep = await saved()
      await expect(handle).toBeFocused()
      await page.keyboard.press('ArrowRight')
      await expect.poll(saved).not.toEqual(oneStep)
      const twoSteps = await saved()
      const undo = page.getByRole('button', { name: '되돌리기', exact: true })
      await undo.click()
      await expect.poll(saved).toEqual(oneStep)
      await undo.click()
      await expect.poll(saved).toEqual(initial)

      await handle.evaluate((button) => {
        for (const repeat of [false, true]) {
          button.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, repeat }))
        }
      })
      await expect.poll(saved).toEqual(twoSteps)
      await undo.click()
      await expect.poll(saved).toEqual(oneStep)
      await undo.click()
      await expect.poll(saved).toEqual(initial)

      await page.locator('.mq-part').filter({ hasText: '몸 전체' }).click()
      const twist = page.getByRole('spinbutton', { name: /^돌기/ })
      await twist.fill('8')
      await twist.press('Enter')
      await expect.poll(async () => (await saved())['root.yaw']).toBe(8)

      await page.locator('.mq-part').filter({ hasText: '왼발' }).click()
      const pin = page.getByRole('button', { name: '발 위치 고정', exact: true })
      await pin.click()
      await expect(pin).toHaveAttribute('aria-pressed', 'true')
      if (shots) await page.screenshot({ path: join(shots, '04-pin-foot.png') })
      await undo.click()
      await expect.poll(saved).toEqual(initial)
      await expect(pin).toHaveAttribute('aria-pressed', 'true')
      await page.locator('.mq-part').filter({ hasText: '오른발' }).click()
      const pitch = page.getByRole('spinbutton', { name: /발끝 들기/ })
      await pitch.fill('-30')
      await pitch.press('Enter')
      await expect.poll(async () => (await saved())['foot_r.bend'] === -30 ||
        (await page.locator('.mq-problem').allTextContents()).join('').includes('발 위치 고정')).toBe(true)
      expect(foot(await read()).distanceTo(foot(motion))).toBeLessThan(0.005)
      await page.locator('.mq-part').filter({ hasText: '몸 전체' }).click()
      await twist.fill('8')
      await twist.press('Enter')
      await expect.poll(async () => (await saved())['root.yaw']).toBe(8)
      expect(foot(await read()).distanceTo(foot(motion))).toBeLessThan(0.005)
      await page.getByRole('listitem', { name: '컷 2' }).click()
      await page.locator('.mq-part').filter({ hasText: '왼발' }).click()
      await expect(pin).toHaveAttribute('aria-pressed', 'false')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})


test('무릎을 굽힌 자세에서 두 발을 고정해 몸을 내리고 놓자마자 나가도 저장한다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-motion-crouch-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '발 고정 시험')
    const standing = { 'leg_l_lo.bend': 18, 'leg_r_lo.bend': 18 }
    const motion: MotionDoc = {
      kind: 'motion', name: '고정 발로 앉기', template: 'humanoid', templateVersion: 1, ground: 'floor',
      cuts: [{ id: 'c1', label: '1', ms: 100 }], keys: { c1: { pose: standing, ease: 'step' } },
      loop: false, travel: 0, hit: null
    }
    const { id } = await addLibraryMotion(lib, 'crouch', motion, false)
    const saved = async () => (await openLibraryDoc(lib, 'motion', id)).document as MotionDoc
    const fit = previewFit(motion, { azimuth: 270, elevation: 0 })
    const initial = posedModel(fit, standing)
    const at = new Vector3().setFromMatrixPosition(parentFrame(fit, initial, standing, null))
    const foot = (model: typeof initial, part: string) => reachPosition(model, { part, at: 'tip' })!
    const bodyY = (doc: MotionDoc) => {
      const pose = motionPose(fit, doc, 0)
      const model = posedModel(fit, pose)
      for (const part of ['foot_l', 'foot_r']) expect(foot(model, part).distanceTo(foot(initial, part))).toBeLessThanOrEqual(0.002)
      return parentFrame(fit, model, pose, null).elements[13]
    }
    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await button(motion.name).click()
      for (const label of ['왼발', '오른발']) {
        await page.locator('.mq-part').getByText(label, { exact: true }).click()
        await button('발 위치 고정').click()
      }
      await page.locator('.mq-part').getByText('몸 전체', { exact: true }).click()
      await button('몸 전체 옮기기').click()
      await expect(page.getByText('고정한 발 2개', { exact: true })).toBeVisible()
      const start = at.clone().add(new Vector3(0, 0.12, 0))
      const end = start.clone().add(new Vector3(0, -0.2, 0))
      await drag(page, start, end, initial)
      await expect.poll(async () => bodyY(await saved())).toBeCloseTo(at.y - 0.2, 2)
      const shots = process.env.AIXEL_E2E_SHOTS
      if (shots) await page.screenshot({ path: join(shots, 'human-pinned.png'), scale: 'css' })
      await button('되돌리기').click()
      await expect.poll(async () => (await saved()).keys.c1.pose).toEqual(standing)

      const a = await screenOf(page, start, initial)
      const b = await screenOf(page, end, initial)
      const back = button('자세·동작')
      await page.mouse.move(a.x, a.y)
      await page.mouse.down()
      await page.evaluate(() => { window.requestAnimationFrame = () => 1 })
      await page.mouse.move(b.x, b.y)
      await page.mouse.up()
      expect((await saved()).keys.c1.pose).toEqual(standing)
      await back.evaluate((element: HTMLButtonElement) => element.click())
      await expect.poll(async () => bodyY(await saved())).toBeCloseTo(at.y - 0.2, 2)
      await expect(page.locator('.mannequin-card').getByRole('button', { name: motion.name, exact: true })).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('사람형·네발·물고기·사슬 없는 몸의 끝을 끌어 동작에 저장한다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-motion-shapes-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '몸별 자세 시험')
    const shapes: { template: string; part: string; name: string; initial: MotionDoc['keys'][string]['pose']; dx: number; dy: number }[] = [
      { template: 'humanoid', part: 'hand_l', name: '사람형 끌기', initial: { 'arm_l_up.raise': -20, 'arm_l_lo.bend': 40 }, dx: 26, dy: -22 },
      { template: 'quadruped', part: 'fl_l_foot', name: '네발 끌기', initial: { 'fl_l_lo.bend': 35 }, dx: 25, dy: -27 },
      { template: 'fish', part: 'tail_fin', name: '물고기 끌기', initial: {}, dx: 35, dy: -22 },
      { template: 'vehicle', part: 'door_l', name: '사슬 없는 틀 끌기', initial: {}, dx: 38, dy: -7 }
    ]
    const docs = await Promise.all(shapes.map(async (shape) => {
      const motion: MotionDoc = {
        kind: 'motion', name: shape.name, template: shape.template, templateVersion: 1,
        cuts: [{ id: 'c1', label: '', ms: 100 }], keys: { c1: { pose: shape.initial, ease: 'step' } },
        loop: false, travel: 0, hit: null
      }
      const { id } = await addLibraryMotion(lib, shape.template, motion, false)
      return { ...shape, id, motion }
    }))
    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      const shots = process.env.AIXEL_E2E_SHOTS
      for (const shape of docs) {
        await test.step(shape.name, async () => {
          await page.locator('.mannequin-card').getByRole('button', { name: shape.name, exact: true }).click()
          const label = partDef(bodyPlanFor(shape.motion), shape.part)!.label
          await page.locator('.mq-part').getByText(label, { exact: true }).click()
          if (shape.template === 'quadruped') {
            await page.getByRole('button', { name: '더 보기', exact: true }).click()
            await expect(page.getByRole('complementary', { name: '편집 옵션' })).toBeVisible()
          }
          const handle = page.getByRole('button', { name: `${label} 끝 끌기` })
          await expect(handle).toBeInViewport()
          if (shots) await page.screenshot({ path: join(shots, `${shape.template}-before.png`) })
          const box = (await handle.boundingBox())!
          const x = box.x + box.width / 2
          const y = box.y + box.height / 2
          await page.mouse.move(x, y)
          await page.mouse.down()
          await page.mouse.move(x + shape.dx, y + shape.dy, { steps: 5 })
          await page.mouse.up()
          await expect.poll(async () => ((await openLibraryDoc(lib, 'motion', shape.id)).document as MotionDoc).keys.c1.pose).not.toEqual(shape.initial)
          if (shots) await page.screenshot({ path: join(shots, `${shape.template}-after.png`), scale: 'css' })
          if (shape.template === 'quadruped') {
            const read = async () => (await openLibraryDoc(lib, 'motion', shape.id)).document as MotionDoc
            const fit = previewFit(shape.motion, { azimuth: 270, elevation: 0 })
            const foot = (doc: MotionDoc) => reachPosition(posedModel(fit, motionPose(fit, doc, 0), motionGround(doc)),
              { part: shape.part, at: 'tip' })!
            const planted = foot(await read())
            await page.getByRole('button', { name: '발 위치 고정', exact: true }).click()
            await page.locator('.mq-part').getByText('가슴', { exact: true }).click()
            const bend = page.getByRole('spinbutton', { name: /아래로 숙이기/ })
            await bend.fill('20')
            await bend.press('Enter')
            await expect.poll(async () => (await read()).keys.c1.pose['chest.bend'] === 20 ||
              (await page.locator('.mq-problem').allTextContents()).join('').includes('발 위치 고정')).toBe(true)
            expect(foot(await read()).distanceTo(planted)).toBeLessThan(0.005)
          }
          await page.getByRole('button', { name: '자세·동작', exact: true }).click()
        })
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
