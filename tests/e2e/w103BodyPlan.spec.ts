import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { createLibrary, openLibrary } from '../../src/core/library'
import { readBodyPlan } from '../../src/shared/bodyPlan'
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
      await page.getByLabel('보는 쪽').selectOption('front')
      const tree = page.getByRole('navigation', { name: '부위 나무' })
      await tree.getByRole('button', { name: /^몸통/ }).click()
      await expect(page.locator('.bp-bound')).toContainText(['길이에 쓰는 체형 값', '굵기에 쓰는 체형 값'])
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
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
