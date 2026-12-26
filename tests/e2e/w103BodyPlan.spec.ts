import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, openLibrary } from '../../src/core/library'
import { toParts } from '../../src/shared/bodyPlanEdit'
import { readBodyPlan, registerBodyPlans } from '../../src/shared/bodyPlan'
import { cameraFor, fitWithin, posedModel, toScreen } from '../../src/shared/mannequinModel'
import { Vector3 } from 'three'
import type { MannequinFit } from '../../src/shared/mannequin'
import { writeTestSettings } from './taskFixture'

test('몸 틀에서 좌우 부위를 끌어 더하고 길이를 바꾼다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w103-body-'))
  try {
    const root = join(temp, 'lib')
    const userData = join(temp, 'user')
    await createLibrary(root, 'W103 몸 틀')
    await mkdir(userData)
    await writeTestSettings(userData)
    const lib = await openLibrary(root)
    const id = await startBodyPlan(lib, { plan: { id: 'humanoid', version: 1 } }, '팔 네 개 몸 틀')
    const firstCopies = [] as { id: string; name: string; picked: string; asymmetric?: boolean }[]
    for (const template of ['humanoid', 'quadruped']) {
      for (const side of ['l', 'r']) {
        const name = `${template} ${side} 첫 편집`
        const copy = await startBodyPlan(lib, { plan: { id: template, version: 1 } }, name)
        firstCopies.push({ id: copy, name, picked: `${template === 'humanoid' ? 'arm' : 'fl'}_${side}_up` })
      }
    }
    const legacy = await startBodyPlan(lib, { plan: { id: 'humanoid', version: 1 } }, '오른 위팔만 긴 몸 틀')
    const legacyView = await openBodyPlan(lib, legacy)
    const document = toParts(legacyView.document)
    const arm = (document.parts as { id: string; rightSize?: { length: number; thick: number } }[]).find(({ id }) => id === 'arm_l_up')!
    arm.rightSize = { length: 1.67, thick: 1.23 }
    await actBodyPlan(lib, legacy, { type: 'replace', hash: legacyView.hash, document, reason: '옛 좌우 배율' })
    firstCopies.push({ id: legacy, name: '오른 위팔만 긴 몸 틀', picked: 'arm_r_up', asymmetric: true })
    const read = () => openBodyPlan(lib, id)
    const expanded = (document: Record<string, unknown>) => readBodyPlan({ ...document, version: 1 }, '시험 몸 틀')
    const confirmed = await actBodyPlan(lib, id, { type: 'confirm', hash: (await read()).hash })
    const versionPath = join(root, 'mannequin', 'bodies', id, 'versions', 'v1.json')
    const version = await readFile(versionPath, 'utf8')
    const app = await electron.launch({ args: ['.', `--user-data-dir=${userData}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const shots = process.env.AIXEL_W103_BODY_SHOTS
      const shot = async (name: string): Promise<void> => {
        if (shots) await page.screenshot({ path: join(shots, name + '.png'), scale: 'css' })
      }
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.getByRole('tab', { name: '몸 틀', exact: true }).click()
      await button('팔 네 개 몸 틀').click()
      await page.getByRole('group', { name: '보는 쪽' }).getByRole('button', { name: '정면', exact: true }).click()
      const tree = page.getByRole('navigation', { name: '부위 나무' })
      await tree.getByRole('button', { name: /^몸통/ }).click()
      await expect(button('길이 배율 직접 적기')).toHaveText('1배')
      await expect(page.getByRole('group', { name: '이 부위를 바꾸는 체형 값' }).getByRole('button').first()).toHaveAttribute('title', /^함께 바뀌는 부위 · .*몸통/)
      await expect(page.locator('.bp-structure')).not.toHaveAttribute('open', '')
      await shot('body-plan')
      const move = async (handle: Locator, dx: number, dy: number): Promise<void> => {
        await expect(handle).toBeVisible()
        const box = (await handle.boundingBox())!
        const x = box.x + box.width / 2, y = box.y + box.height / 2
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + dx, y + dy, { steps: 6 })
      }
      await move(button('옆 관절에 좌우 부위 더하기'), 105, 0)
      await expect(page.locator('.bp-extension')).toBeVisible()
      await expect(page.locator('.bp-preview figcaption')).toContainText('길이')
      await shot('body-adding')
      await page.mouse.up()
      await expect(tree.getByRole('button', { name: /^부위 1.*고름/ })).toBeVisible()
      await expect.poll(async () => expanded((await read()).document).parts.filter(({ id }) => /^part_1_[lr]$/.test(id)).length).toBe(2)
      await move(button('관절에 부위 더하기'), 75, 0)
      await page.mouse.up()
      await expect(tree.getByRole('button', { name: /^부위 2.*고름/ })).toBeVisible()
      const before = await read()
      expect(expanded(before.document).chains).toMatchObject({
        limb_1_l: ['part_1_l', 'part_2_l'],
        limb_1_r: ['part_1_r', 'part_2_r'],
      })
      const length = button('길이 끌기')
      const start = await length.getAttribute('style')
      await move(length, 40, 0)
      await expect(length).not.toHaveAttribute('style', start!)
      const dragged = await page.locator('.bp-preview figcaption').innerText()
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await expect(length).toHaveAttribute('style', start!)
      expect((await read()).hash).toBe(before.hash)
      await move(length, 40, 0)
      await expect(page.locator('.bp-preview figcaption')).toHaveText(dragged)
      await page.mouse.up()
      await expect.poll(async () => (await read()).hash).not.toBe(before.hash)
      const parts = expanded((await read()).document).parts
      const left = parts.find(({ id }) => id === 'part_2_l')!
      expect(left.size!.length).toBeGreaterThan(1)
      expect(parts.find(({ id }) => id === 'part_2_r')!.size).toEqual(left.size)
      expect(parts.filter(({ id }) => !/^part_2_[lr]$/.test(id))).toEqual(expanded(before.document).parts.filter(({ id }) => !/^part_2_[lr]$/.test(id)))
      await shot('body-paired-length')
      await move(length, 400, 0)
      await expect(page.locator('.bp-preview figcaption')).toHaveText('길이 ×3 한계')
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await button('되돌리기').click()
      await expect.poll(async () => (await read()).hash).toBe(before.hash)
      expect(await readFile(versionPath, 'utf8')).toBe(version)
      expect(confirmed.version).toBe(1)
      await page.locator('.bp-page .crumb-link', { hasText: '라이브러리' }).click()
      for (const copy of firstCopies) {
        await button(copy.name).click()
        await page.getByRole('group', { name: '보는 쪽' }).getByRole('button', { name: '정면', exact: true }).click()
        const initial = await openBodyPlan(lib, copy.id)
        const plan = expanded(initial.document)
        registerBodyPlans([plan])
        const base: MannequinFit = { template: plan.id, templateVersion: 1, body: {}, joints: {}, extras: [], rest: {},
          view: { azimuth: 0, elevation: 0 }, scale: 40, ground: { x: 48, y: 90 } }
        const fit = { ...base, ...fitWithin(base, { left: 6, top: 6, right: 89, bottom: 89 }) }
        const model = posedModel(fit)
        const world = model.world.get(copy.picked)!
        const part = model.parts.find(({ id }) => id === copy.picked)!
        const center = toScreen(fit, cameraFor(fit.view), new Vector3().lerp(part.tip, 0.55).applyMatrix4(world))
        const canvas = page.getByLabel('3D 몸 틀')
        const box = (await canvas.boundingBox())!
        await canvas.click({ position: { x: center.x * box.width / 96, y: center.y * box.height / 96 } })
        const length = button('길이 끌기')
        await expect(length).toBeVisible()
        await expect(button('굵기 끌기')).toBeVisible()
        if (copy.asymmetric) {
          const joint = toScreen(fit, cameraFor(fit.view), new Vector3().applyMatrix4(world))
          const dx = center.x - joint.x
          const dy = center.y - joint.y
          const distance = Math.hypot(dx, dy)
          await move(length, 8 * dx / distance, 8 * dy / distance)
          await page.mouse.up()
          await expect.poll(async () => {
            const saved = expanded((await openBodyPlan(lib, copy.id)).document)
            return saved.parts.find(({ id }) => id === 'arm_r_up')?.size?.length
          }).toBeGreaterThan(1.67)
          const saved = expanded((await openBodyPlan(lib, copy.id)).document)
          expect(saved.parts.find(({ id }) => id === 'arm_r_up')?.size?.thick).toBe(1.23)
          continue
        }
        const add = button('관절에 부위 더하기')
        // A straight inward drag does not make a downward part.
        await move(add, (48 - center.x) > 0 ? 75 : -75, 0)
        await page.mouse.up()
        await expect(page.locator('.bp-preview figcaption')).toHaveText('이쪽으로는 붙일 수 없음')
        expect((await openBodyPlan(lib, copy.id)).hash).toBe(initial.hash)
        await move(add, 0, 65)
        await expect(page.locator('.bp-extension')).toBeVisible()
        await page.mouse.up()
        await expect(tree.getByRole('button', { name: /^부위 1.*고름/ })).toBeVisible()
        const built = await openBodyPlan(lib, copy.id)
        const parent = copy.picked.replace(/_r_/, '_l_')
        const parts = built.document.parts as Record<string, unknown>[]
        expect(parts.find(({ id }) => id === 'part_1_l')).toMatchObject({ parent, pair: true })
        expect(parts.find(({ id }) => id === 'part_1_l')?.joint).toEqual(parts.find(({ id }) => id === parent)?.tip)
        await length.focus()
        for (let step = 0; step < 3; step++) await page.keyboard.press('ArrowUp')
        await expect(length).toBeFocused()
        await expect.poll(async () => Number((await openBodyPlan(lib, copy.id)).draft.parts.find(({ id }) => id === 'part_1_l')?.size.length)).toBe(1.15)
        await page.locator('.bp-page .crumb-link', { hasText: '라이브러리' }).click()
      }
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
