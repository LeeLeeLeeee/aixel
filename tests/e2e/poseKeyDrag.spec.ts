import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Vector3 } from 'three'
import { createLibrary } from '../../src/core/library'
import { addLibraryMotion, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import { motionPose } from '../../src/shared/bodyMotion'
import { bodyMotionDefaults } from '../../src/shared/bodyMotionDefaults'
import { DIRECTION_AZIMUTH } from '../../src/shared/mannequin'
import { cameraFor, parentFrame, posedModel } from '../../src/shared/mannequinModel'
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
        await page.getByRole('button', { name: '옮기기', exact: true }).click()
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
      await expect.soft(page.locator('.mq-problem')).toHaveText('몸 전체 바닥에서 띄우기는 0–2칸입니다 · 끝에서 멈췄습니다')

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
