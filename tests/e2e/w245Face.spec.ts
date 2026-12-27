// W245 표정: from a confirmed upper body to five moving expressions, with a stand-in AI.
import { _electron as electron, expect, test } from '@playwright/test'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import { encodePng } from '../../src/core/png'
import { createCharacter } from '../../src/core/stages'
import { faceAction } from '../../src/core/stages/faces'
import type { FaceValues } from '../../src/shared/face'
import { drawFox, FOX } from '../fixtures/faceFixture'
import { seedTouch } from '../fixtures/rigCharacter'
import { writeTestSettings } from './taskFixture'

test('확정한 상반신에서 얼굴 자리, 시안, 정점, 움직임까지 그리고 선과 박자를 끌어 고친다', async ({}, info) => {
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w245-'))
  const shot = (name: string): string => process.env.W245_SHOTS ? join(process.env.W245_SHOTS, `${name}.png`) : info.outputPath(`${name}.png`)
  try {
    const lib = await createLibrary(join(temp, 'lib'), '표정 시험')
    const { asset } = await createCharacter(lib.root, { name: '여우', request: '여우', gameId: null, composition: { range: 'upper', face: 'visible', view: 'front' } })
    await seedTouch(asset, drawFox())
    const target = { root: lib.root, assetId: asset.meta.assetId }
    const peak: FaceValues = { ...FOX, notes: { mouth: '벌린 입' }, mouth: [[[56, 80], [70, 82], [84, 80]], [[56, 80], [70, 92], [84, 80]]],
      ears: [[[34, 40], [18, 32], [8, 22], [32, 24], [50, 30]], [[90, 30], [108, 24], [132, 22], [122, 32], [106, 40]]] }
    const given = join(temp, 'given'), bin = join(temp, 'bin')
    await Promise.all([given, bin, join(temp, 'codex-account')].map((folder) => mkdir(folder)))
    await writeFile(join(given, 'rest.json'), JSON.stringify(FOX))
    await writeFile(join(given, 'peak.json'), JSON.stringify(peak))
    await writeFile(join(given, 'concept.png'), encodePng(drawFox()))
    await writeFile(join(bin, 'codex'), `#!/bin/sh\nFAKE_FACE="${given}" exec node "${resolve('tests/fixtures/fake-face-cli.mjs')}" "$@"\n`)
    await chmod(join(bin, 'codex'), 0o755)
    await writeTestSettings(join(temp, 'electron'), { agyDraw: false })
    const calls = async (): Promise<string[]> => (await readFile(join(given, 'calls.txt'), 'utf8')).trim().split('\n')

    const app = await electron.launch({ args: ['.', '--user-data-dir=' + join(temp, 'electron')],
      env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}`, CODEX_HOME: join(temp, 'codex-account'), QUIET_WINDOW: '1' } })
    try {
      const page = await app.firstWindow()
      page.setDefaultTimeout(10_000)
      await page.setViewportSize({ width: 1280, height: 760 })
      await page.evaluate(() => localStorage.setItem('aixel.runTool', 'codex'))
      const todo = page.locator('.ws-todo'), next = todo.locator('.ws-next'), map = page.locator('.ws-map')
      const tile = (name: string) => page.getByRole('article', { name, exact: true })
      const button = (name: string | RegExp) => page.getByRole('button', { name })

      // 1. 얼굴 자리.
      await button('여우').first().click()
      await expect(button('표정 만들기')).toBeVisible()
      await page.screenshot({ path: shot('0-open') })
      await button('표정 만들기').click()
      await expect(next).toContainText('얼굴 자리 읽기')
      await next.click()
      await expect(next).toHaveText('얼굴 자리 확정', { timeout: 20_000 })
      await page.screenshot({ path: shot('1-rest') })
      await next.click()

      // 2. 시안: four of five, one of them asked again.
      await tile('경멸').getByRole('checkbox').click()
      await expect(next).toContainText('시안 4장 그리기')
      await next.click()
      await expect(next).toContainText('정점 4장 그리기', { timeout: 30_000 })
      await button('＋ 표정').click()
      await page.getByLabel('표정 이름').fill('놀람')
      await page.getByLabel('어떤 얼굴').fill('눈을 크게 뜨고 귀가 곧게 선 얼굴')
      const move = page.getByLabel('움직임', { exact: true })
      await expect(move).toHaveValue('surprise')
      const eye = page.locator('.fw-rest path[data-line="eye"]').first()
      const firstEye = await eye.getAttribute('d')
      await expect.poll(() => eye.getAttribute('d')).not.toBe(firstEye)
      await button('일시 정지').click()
      await button('재생').click()
      await move.selectOption('angry')
      await page.getByLabel('표정 이름').fill('깜짝 놀람')
      await expect(move).toHaveValue('angry')
      await page.getByLabel('표정 이름').fill('놀람')
      await button('더하기').click()
      await expect(next).toContainText('시안 1장 그리기')
      await next.click()
      await expect(next).toContainText('정점 5장 그리기', { timeout: 30_000 })
      await tile('웃음').getByRole('button', { name: '다시 요청' }).click()
      await page.getByLabel('바꿀 점').fill('입을 더 크게')
      await page.keyboard.press('Enter')
      await expect(tile('웃음')).toContainText('2 / 2', { timeout: 20_000 })
      await page.screenshot({ path: shot('2-concepts') })

      // 3. 정점, and one ear dragged.
      await expect(next).toBeEnabled({ timeout: 20_000 })
      await next.click()
      await expect(next).toContainText('정점 5장 확정하고 움직임 그리기', { timeout: 40_000 })
      await page.screenshot({ path: shot('3-peaks') })
      await tile('화남').getByRole('button', { name: '고치기' }).click()
      const picture = page.locator('.fw-model .fw-picture'), box = (await picture.boundingBox())!
      const cell = box.width / 140
      const at = (x: number, y: number): [number, number] => [box.x + x * cell, box.y + y * cell]
      await page.mouse.click(...at(16, 29))
      const tip = button('왼쪽 귀 끝')
      await expect(tip).toBeVisible()
      await expect(button('오른쪽 귀 끝')).toHaveCount(0)
      await button('좌우 함께').click()
      await tip.focus()
      for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowDown')
      await expect(page.locator('.fw-tag-knob')).toContainText('왼쪽 귀 끝')
      await expect(next).toContainText('왼쪽 귀 다시 그리기')
      await page.screenshot({ path: shot('4-model') })
      await button('되돌리기').click()
      await button('다시 하기').click()
      await next.click()
      await expect(next).toHaveText('정점 모두 보기', { timeout: 20_000 })
      const angry = (await faceAction(target, { type: 'open' })).expressions.find(({ name }) => name === '화남')!
      expect(angry.peak!.edited).toBeUndefined()
      expect(angry.peak!.values.ears[0]![2][1]).toBeGreaterThan(peak.ears[0]![2][1])
      expect(angry.peak!.values.ears[1]).toEqual(peak.ears[1])
      await next.click()

      // 4. 움직임.
      await next.click()
      await expect(map.locator('[data-tab=motions]')).toHaveAttribute('aria-current', 'step')
      await expect(next).toHaveText('확정하고 보내기', { timeout: 40_000 })
      await expect(tile('경멸')).toHaveCount(0)
      await page.screenshot({ path: shot('5-motions') })

      // 5. 박자: a new cut takes its time from its neighbours, an edge moves time between two cuts.
      await tile('폭소').getByRole('button', { name: '박자' }).click()
      const whole = (await page.locator('.ct-caption span').textContent())!
      await page.locator('.fw-cut').nth(3).click()
      const slices = page.locator('.ct-slice'), count = await slices.count()
      await button('＋ 사이 컷').click()
      await expect(slices).toHaveCount(count + 1)
      await expect(next).toContainText('새 컷 그리기')
      await next.click()
      await expect(next).toHaveText('표정 모두 보기', { timeout: 20_000 })
      const before = await page.locator('.ct-pick').first().getAttribute('aria-label')
      const grip = (await page.locator('.ct-grip').first().boundingBox())!
      await page.mouse.move(grip.x + 8, grip.y + 10)
      await page.mouse.down()
      await page.mouse.move(grip.x - 32, grip.y + 10, { steps: 3 })
      await page.mouse.up()
      await expect(page.locator('.ct-pick').first()).not.toHaveAttribute('aria-label', before!)
      await expect(page.locator('.ct-caption span')).toHaveText(whole)
      await page.screenshot({ path: shot('6-timing') })
      for (const line of await page.locator('.ws-canvas, .ws-timeline, .fw-tiles, .fw-cuts').evaluateAll((nodes) => nodes.map((node) => node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1))) expect(line).toBe(true)

      // 6. GIF, then the motions confirmed and sent.
      const gif = join(temp, 'faces.gif')
      await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = (async () => ({ canceled: false, filePath })) as unknown as typeof dialog.showSaveDialog }, gif)
      await next.click()
      await button('GIF로 저장').click()
      await button('나란히').first().click()
      await expect(page.getByText('GIF 저장함')).toBeVisible()
      expect((await readFile(gif)).subarray(0, 6).toString('latin1')).toBe('GIF89a')
      await next.click()
      const side = page.getByLabel('게임에 보내기 확인')
      await expect(side).toContainText('✓폭소')
      await expect(side).toContainText('✓놀람')
      await page.screenshot({ path: shot('7-send') })
      await side.getByRole('button', { name: '자세히' }).click()
      await expect(page.getByRole('row', { name: /^폭소 동작/ })).toBeVisible()
      await page.screenshot({ path: shot('8-details') })
      await button('여우').click()
      await map.locator('[data-tab=motions]').click()
      await next.click()
      await side.getByRole('button', { name: '보내기', exact: true }).click()
      await expect(side).toContainText('1번째 묶음')
      expect(await page.locator('.ws-side').evaluate((node) => node.scrollHeight <= node.clientHeight + 1 && node.scrollWidth <= node.clientWidth + 1)).toBe(true)
      await page.screenshot({ path: shot('9-sent') })
      expect((await calls()).filter((line) => line.startsWith('concept'))).toHaveLength(6)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
