import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { writeClassicSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Vector3 } from 'three'
import { createLibrary } from '../../src/core/library'
import { addLibraryMotion, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import { motionGround, motionPose } from '../../src/shared/bodyMotion'
import { bodyMotionDefaults } from '../../src/shared/bodyMotionDefaults'
import { DIRECTION_AZIMUTH, numberText } from '../../src/shared/mannequin'
import { angleFrame, cameraFor, parentFrame, posedModel } from '../../src/shared/mannequinModel'
import { previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'

// M23 fix review: a handle drag in the 모형 동작 editor saves only the values the person moved. An axis left alone keeps
// the key's value (or stays absent), a rootYCells height stops at 0–2 cells with that range in its words, and the
// automatic wave angles the screen adds are not written into the key.

const ORBIT = { azimuth: 315, elevation: 15 }

async function screenOf(page: Page, p: Vector3): Promise<{ x: number; y: number }> {
  const box = await page.locator('.sc-live').boundingBox()
  if (!box) throw new Error('3D 보기가 없습니다')
  const { r, u } = cameraFor(ORBIT)
  const q = p.clone().sub(new Vector3(0, 0.5, 0))
  const half = 0.8
  return { x: box.x + box.width / 2 + (q.dot(r) / (half * box.width / box.height)) * box.width / 2, y: box.y + box.height / 2 - (q.dot(u) / half) * box.height / 2 }
}

/** Presses the model at `from` (its own handle along that axis) and drags it to `to`. */
async function drag(page: Page, from: Vector3, to: Vector3): Promise<void> {
  const a = await screenOf(page, from)
  const b = await screenOf(page, to)
  await page.mouse.move(a.x, a.y)
  await page.mouse.down()
  await page.mouse.move(b.x, b.y, { steps: 8 })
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

    await writeClassicSettings(join(temp, 'electron'))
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
        await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
        await page.locator('.mannequin-card').getByRole('button', { name, exact: true }).click()
        await expect(page.locator('.ed-crumb-dim')).toHaveText(name)
        await page.locator('.mq-part', { hasText: '몸 전체' }).click()
        const more = page.getByRole('button', { name: '더 보기', exact: true })
        await more.click()
        await page.getByRole('button', { name: '몸 전체 옮기기', exact: true }).click()
        await more.click()
      }
      const xDrag = async (id: string) => {
        const at = await rootAt(id)
        await drag(page, at.clone().add(new Vector3(0.12, 0, 0)), at.clone().add(new Vector3(0.32, 0, 0)))
        await expect.poll(async () => (await keyPose(id))['root.x'] ?? 0).not.toBe(0)
      }

      // ① The X arrow alone: root.y stays 1.5 cells, and a key with no height gets none.
      await openRootMove('칸 높이 동작')
      await xDrag(cellsId)
      expect.soft(Object.keys(await keyPose(cellsId)).sort()).toEqual(['root.x', 'root.y'])
      expect.soft((await keyPose(cellsId))['root.y']).toBe(1.5)
      // ③ Down past the floor: 0 cells, in the words of the cell range.
      const at = await rootAt(cellsId)
      await drag(page, at.clone().add(new Vector3(0, 0.12, 0)), at.clone().add(new Vector3(0, -0.15, 0)))
      await expect.poll(async () => (await keyPose(cellsId))['root.y']).toBe(0)
      await expect.soft(page.locator('.mq-problem')).toHaveText('바닥에서 띄우기 · 0–2픽셀 · 끝에서 멈춤')

      await page.locator('.ed-crumb-link').click()
      await openRootMove('높이 없는 동작')
      await xDrag(noHeightId)
      expect.soft(Object.keys(await keyPose(noHeightId))).toEqual(['root.x'])

      // ② A fish 헤엄 key: moving the body leaves the automatic wave angles out of the key.
      await page.locator('.ed-crumb-link').click()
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
    await writeClassicSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      await page.locator('.mannequin-card').getByRole('button', { name: motion.name, exact: true }).click()
      await page.locator('.mq-part', { hasText: '왼 위팔' }).click()
      const label = page.locator('.mq-ring-label')
      const input = page.getByRole('spinbutton', { name: '앞으로 들기' })
      const undo = page.getByRole('button', { name: '되돌리기', exact: true })
      await expect(label).toHaveText('-22.5°')

      const fit = previewFit({ template: motion.template, templateVersion: motion.templateVersion }, { azimuth: 270, elevation: 0 })
      const pose = motionPose(fit, motion, 0)
      const joint = angleFrame({ ...fit, rest: pose }, posedModel(fit, pose, motionGround(motion)), pose, 'arm_l_up', 'raise')
      const point = new Vector3(0, 0.16 * Math.cos(0.7), 0.16 * Math.sin(0.7)).applyMatrix4(joint)
      const towardNegative = new Vector3(1, 0, 0).transformDirection(joint).cross(cameraFor(ORBIT).d).normalize()
      const start = await screenOf(page, point)
      const end = await screenOf(page, point.clone().addScaledVector(towardNegative, 0.18))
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
    await writeClassicSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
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
