import { _electron as electron, expect, test } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { addLibraryMotion, openLibraryDoc } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import { previewFit, type MotionDoc } from '../../src/shared/mannequinMotion'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { typeOn } from './typeValue'

test('W56b 무기 각도: 동작 편집기에서 컷마다 고치고, 좌우 뒤집기로 부호가 바뀐다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-w56b-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), 'W56b 시험')
    const attack = templateById('humanoid-attack')!
    const base = templateMotion(attack, defaultValues(attack), basisOf(previewFit({ template: 'humanoid', templateVersion: 1 }, { azimuth: 0, elevation: 0 })))
    const { id } = await addLibraryMotion(lib, 'sword', { ...base, name: '검 내려 베기' }, false, [])
    const draft = async () => (await openLibraryDoc(lib, 'motion', id)).document as MotionDoc

    await writeTestSettings(join(temp, 'electron'))
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await page.locator('.mannequin-card').getByRole('button', { name: '검 내려 베기', exact: true }).click()
      // The 공격 틀's 무기 휘두름 (15°): cut 2 tips the weapon back.
      await page.getByRole('listitem', { name: '컷 2' }).click()
      const strip = await page.getByRole('list', { name: '컷 띠' }).boundingBox()
      await page.getByRole('button', { name: '더 보기', exact: true }).click()
      const options = page.getByRole('complementary', { name: '편집 옵션' })
      const weapon = page.getByRole('button', { name: '무기 각도 끌기', exact: true })
      const value = page.getByRole('button', { name: '무기 각도 직접 적기', exact: true })
      await weapon.focus()
      await expect(value).toHaveText('15°')
      await typeOn(page, weapon, 45)
      await expect(value).toHaveText('45°')
      await expect.poll(async () => (await draft()).cuts[1].weaponAngle).toBe(45)
      expect(await page.getByRole('list', { name: '컷 띠' }).boundingBox()).toEqual(strip)
      await options.getByRole('button', { name: '좌우 뒤집기', exact: true }).click()
      await expect.poll(async () => (await draft()).cuts[1].weaponAngle).toBe(-45)
      await weapon.focus()
      await expect(value).toHaveText('-45°')
      // The line's end turns round the hand; one drag is one edit.
      const box = (await weapon.boundingBox())!
      const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 14, y + 14, { steps: 6 })
      await expect(value).not.toHaveText('-45°')
      const turned = Number.parseInt(await value.innerText(), 10)
      expect((await draft()).cuts[1].weaponAngle).toBe(-45)
      await page.mouse.up()
      await expect.poll(async () => (await draft()).cuts[1].weaponAngle ?? 0).toBe(turned)
      await page.getByRole('button', { name: '되돌리기', exact: true }).click()
      await expect.poll(async () => (await draft()).cuts[1].weaponAngle).toBe(-45)
      // 0 leaves the cut without the field (the weapon follows the hand).
      await typeOn(page, weapon, 0)
      await expect.poll(async () => 'weaponAngle' in (await draft()).cuts[1]).toBe(false)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
