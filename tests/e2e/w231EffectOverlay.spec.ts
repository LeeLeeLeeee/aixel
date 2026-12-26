import { expect, test } from '@playwright/test'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { writeExportBundle } from '../../src/core/exportBundle'
import { sha256 } from '../../src/core/hash'
import { colors, explosion, layeredEffect, solid } from '../fixtures/layeredEffects'
import { oldPlan, planCuts } from '../fixtures/oldPlan'
import { requirePrereqs } from './prereqs'
import { tallCopy } from './w81AssetFixture'
import { expectMotion, openStage } from './w82Tabs'

requirePrereqs('python', 'onboarding')

/** In no other layer of the blast. */
const LATE = '#12ef34'

/** Every file of the character, by content. */
async function filesOf(dir: string): Promise<Record<string, string>> {
  const files = (await readdir(dir, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile())
  return Object.fromEntries(await Promise.all(files.map(async (entry) => {
    const path = join(entry.parentPath, entry.name)
    return [path, sha256(await readFile(path))]
  })))
}

test('W231: 확정하지 않은 동작에 이펙트를 뒤와 앞에 얹어 보고, 캐릭터 파일은 그대로다', async () => {
  test.setTimeout(120_000)
  const { fixture, assetId, open } = await tallCopy('W231 이펙트')
  await oldPlan(fixture.library, assetId, { name: '공격', cuts: planCuts(3) })
  await layeredEffect(fixture.library, '시험 폭발', explosion)
  await layeredEffect(fixture.library, '색이 바뀌는 폭발', (put) => {
    const doc = explosion(put), late = put(solid(48, 48, LATE))
    return { ...doc, layers: doc.layers.map((layer) => layer.body.kind !== 'frames' ? layer
      : { ...layer, body: { ...layer.body, cuts: layer.body.cuts.map((cut, i) => i < 3 ? cut : { ...cut, image: late }) } }) }
  })
  const asset = await openAsset(fixture.library, assetId)
  /** What the game gets, without the number and the time of the sending. */
  const sent = async () => {
    const { dir } = await writeExportBundle(fixture.library, assetId)
    const { exportVersion: _version, exportedAt: _at, ...json } = JSON.parse(await readFile(join(dir, 'export.json'), 'utf8')) as Record<string, unknown>
    const { [join(dir, 'export.json')]: _json, ...files } = await filesOf(dir)
    return { files, json }
  }
  try {
    const first = await sent()
    expect(Object.keys(first.files).length).toBeGreaterThan(0)
    await open(async (page) => {
      await page.setViewportSize({ width: 1280, height: 800 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^공격/)
      await expectMotion(page, '공격', 30_000)
      // The app may still be writing what it opened.
      let before: Record<string, string> = {}
      await expect(async () => {
        before = await filesOf(asset.dir)
        await page.waitForTimeout(300)
        expect(await filesOf(asset.dir)).toEqual(before)
      }).toPass({ timeout: 10_000 })
      const openButton = page.getByRole('button', { name: '이펙트 얹어 보기', exact: true })
      await openButton.click()
      const dialog = page.getByRole('dialog', { name: '이펙트 얹어 보기' })
      await expect(dialog.getByTestId('effect-stage-canvas')).toBeVisible()
      await dialog.getByRole('button', { name: '멈춤', exact: true }).click()
      // The blast is one orange square round the body: how much of the picture is orange tells what covers what.
      const cellsOf = (color: string) => dialog.getByTestId('effect-stage-canvas').evaluate((canvas: HTMLCanvasElement, color) => {
        const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
        const [r, g, b] = [1, 3, 5].map((i) => parseInt(color.slice(i, i + 2), 16))
        let count = 0
        for (let i = 0; i < data.length; i += 4) if (data[i] === r && data[i + 1] === g && data[i + 2] === b) count++
        return count
      }, color)
      const orange = () => cellsOf(colors[1])
      const time = dialog.getByRole('slider', { name: '시간' })
      const pick = async (side: '앞' | '뒤', name: string) => {
        const select = dialog.getByRole('combobox', { name: `${side} 이펙트 고르기` })
        await select.selectOption(name ? { label: `${name} · 레이어` } : '')
      }
      await expect(dialog.getByTestId('fxs-where')).toContainText('동작 컷')
      expect(await orange()).toBe(0)

      // While stopped, a cut that was never shown is there at once, however slowly its picture is read.
      await page.evaluate(() => {
        const decode = HTMLImageElement.prototype.decode
        HTMLImageElement.prototype.decode = async function () {
          await new Promise((done) => setTimeout(done, 400))
          return decode.call(this)
        }
      })
      await pick('앞', '색이 바뀌는 폭발')
      await time.fill('10')
      await expect.poll(orange).toBeGreaterThan(0)
      expect(await cellsOf(LATE)).toBe(0)
      await time.fill('250')
      // Sooner than a picture could be read now.
      await expect.poll(() => cellsOf(LATE), { timeout: 300, intervals: [50] }).toBeGreaterThan(0)

      await time.fill('20')
      await pick('앞', '시험 폭발')
      await dialog.getByRole('combobox', { name: '앞 붙는 자리' }).selectOption('몸 가운데')
      await expect.poll(orange).toBeGreaterThan(0)
      const front = await orange()
      await pick('앞', '')
      await expect.poll(orange).toBe(0)
      await pick('뒤', '시험 폭발')
      await dialog.getByRole('combobox', { name: '뒤 붙는 자리' }).selectOption('몸 가운데')
      await expect.poll(orange).toBeGreaterThan(0)
      expect(await orange()).toBeLessThan(front)

      // It starts with its own cut.
      await dialog.getByRole('combobox', { name: '뒤 시작 컷' }).selectOption('2')
      await expect.poll(orange).toBe(0)
      await time.fill('140')
      await expect.poll(orange).toBeGreaterThan(0)

      const fits = await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth && element.scrollHeight <= element.clientHeight
        && element.getBoundingClientRect().bottom <= window.innerHeight)
      expect(fits).toBe(true)

      // The choice stays for the next look, and nothing of the character was written.
      await dialog.getByRole('button', { name: '닫기', exact: true }).click()
      await expect(dialog).toHaveCount(0)
      await openButton.click()
      await expect(dialog.getByRole('combobox', { name: '뒤 시작 컷' })).toHaveValue('2')
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect(async () => expect(await filesOf(asset.dir)).toEqual(before)).toPass({ timeout: 5000 })
    })
    expect(await sent()).toEqual(first)
  } finally {
    await fixture.dispose()
  }
})
