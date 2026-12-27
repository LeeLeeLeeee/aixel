import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { actLibraryDoc, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import { decodePng } from '../../src/core/png'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { writeTestSettings } from './taskFixture'
import { typeValue } from './typeValue'

test('동작 관리에서 세 시점의 전체 시트를 보고, 반전 방향을 저장하고 편집에서 돌아온다', async ({}, info) => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-motionboard-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '동작 관리 시험')
    const id = await startMotion(lib, 'humanoid-walk')
    const largeId = await startMotion(lib, 'humanoid-walk')
    const largeView = await openLibraryDoc(lib, 'motion', largeId)
    const large = largeView.document as MotionDoc
    await actLibraryDoc(lib, 'motion', largeId, {
      type: 'edit', hash: largeView.hash, reason: '24컷 시트 시험',
      document: { ...large, name: '24컷 걷기', cuts: [...large.cuts, ...Array.from({ length: 24 - large.cuts.length }, (_, i) => ({ ...large.cuts[0], id: `extra-${i}` }))] },
    })
    const waveId = await startMotion(lib, 'humanoid-wave')
    const standId = await startMotion(lib, 'quadruped-stand')
    const wave = (await openLibraryDoc(lib, 'motion', waveId)).document as MotionDoc
    const stand = (await openLibraryDoc(lib, 'motion', standId)).document as MotionDoc
    const user = join(temp, 'electron')
    const folder = join(temp, 'sheets')
    await mkdir(folder)
    await writeTestSettings(user)
    const app = await electron.launch({ args: ['.', '--user-data-dir=' + user], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 760 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await page.getByRole('tab', { name: '자세·동작', exact: true }).click()
      await button('동작 관리').click()
      const motion = (await openLibraryDoc(lib, 'motion', id)).document as MotionDoc
      const card = (id: string) => page.locator(`[data-motion="${id}"]`)
      const pick = (id: string) => card(id).locator('.mb-pick').click()
      const bodies = page.getByRole('group', { name: '몸 틀' }).getByRole('button')
      await bodies.nth(1).click()
      await expect(card(standId)).toContainText(stand.name)
      await expect(card(id)).toHaveCount(0)
      await bodies.first().click()
      await expect(card(standId)).toHaveCount(0)
      // Every motion shows its cuts before anything is pressed.
      await expect(card(id).locator('.mb-strip canvas')).toHaveCount(motion.cuts.length)
      await pick(id)
      const direction = page.getByRole('combobox', { name: '시점', exact: true })
      const rows = page.locator('[data-sheet-direction]')
      const check = async (camera: string, dirs: string[]) => {
        await direction.selectOption(camera)
        await expect(rows).toHaveCount(dirs.length)
        expect(await rows.evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-sheet-direction')))).toEqual(dirs)
        for (const dir of dirs) {
          const row = page.locator(`[data-sheet-direction="${dir}"]`)
          await expect(row.locator('canvas')).toHaveCount(motion.cuts.length)
          await expect(row.locator('figcaption').first()).toContainText(`1 · ${motion.cuts[0].ms}ms`)
        }
        await expect(rows.last().getByRole('button', { name: 'PNG로 저장' })).toBeEnabled()
        await page.screenshot({ path: info.outputPath(`${camera}.png`) })
      }
      await check('side', ['e', 'w'])
      await check('top-down', ['s', 'e', 'n', 'w'])
      const pixelsOf = (dir: string) => page.locator(`[data-sheet-direction="${dir}"] canvas`).first().evaluate((canvas: HTMLCanvasElement) => {
        const { width, height } = canvas
        const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height)
        const cells = new Uint32Array(data.buffer)
        return Array.from({ length: height }, (_, y) => Array.from(cells.subarray(y * width, (y + 1) * width)))
      })
      expect(await pixelsOf('w')).toEqual((await pixelsOf('e')).map((row) => row.reverse()))
      await check('quarter', ['se', 'ne', 'sw', 'nw'])
      await direction.selectOption('side')
      await page.getByLabel('바닥선').check()
      const west = page.locator('[data-sheet-direction="w"]')
      const firstCut = west.locator('canvas').first()
      await expect(firstCut).toBeVisible()
      const bytes = await firstCut.evaluate((canvas: HTMLCanvasElement) => Array.from(canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data))
      const save = west.getByRole('button', { name: 'PNG로 저장', exact: true })
      await app.evaluate(({ dialog }) => {
        dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] })
      })
      await save.click()
      await expect(save).toBeEnabled()
      await app.evaluate(({ dialog }, path) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [path] })
      }, folder)
      await save.click()
      await expect(page.locator('.mb-sheets [role="status"]')).toContainText('PNG 시트 저장')
      expect(Array.from(decodePng(await readFile(join(folder, `${motion.name}-w`, '1.png'))).data)).toEqual(bytes)
      await save.click()
      await expect(button('덮어쓰기')).toBeVisible()
      await button('취소').click()
      await save.click()
      await button('덮어쓰기').click()
      await expect(page.locator('.mb-sheets [role="status"]')).toContainText('PNG 시트 저장')
      await west.getByRole('button', { name: '왼쪽', exact: true }).click()
      await button('재생').click()
      await expect(west.locator('[aria-current="true"]')).not.toContainText(`1 · ${motion.cuts[0].ms}ms`)
      await button('멈춤').click()
      await button('자세 고치기').click()
      await expect(page.locator('.ed-title')).toHaveText('내 동작 · 편집기')
      await button('더 보기').click()
      await page.getByRole('listitem', { name: '컷 1' }).click()
      await typeValue(page, '컷 1 시간', 200)
      await expect.poll(async () => ((await openLibraryDoc(lib, 'motion', id)).document as MotionDoc).cuts[0].ms).toBe(200)
      await button('동작 관리').click()
      await expect(direction).toHaveValue('side')
      await expect(page.getByLabel('관절 점')).not.toBeChecked()
      await expect(west.locator('figcaption').first()).toContainText('1 · 200ms')
      await pick(waveId)
      await expect(page.getByText('한 번', { exact: false })).toBeVisible()
      await button('재생').click()
      await expect(button('재생')).toBeVisible()
      await expect(west.locator('[aria-current="true"]')).toContainText(`${wave.cuts.length} ·`)
      await pick(largeId)
      await expect(west.locator('canvas')).toHaveCount(24)
      await page.getByLabel('배율').selectOption('4')
      const measure = await direction.evaluateHandle((select) => {
        let start = 0
        let firstRow = 0
        let full = 0
        const longTasks: number[] = []
        const perf = new PerformanceObserver((entries) => {
          for (const entry of entries.getEntries()) {
            if (start && entry.startTime >= start && (!full || entry.startTime < full)) longTasks.push(entry.duration)
          }
        })
        perf.observe({ entryTypes: ['longtask'] })
        select.addEventListener('change', () => { start = performance.now() }, { once: true })
        const observer = new MutationObserver(() => {
          const east = document.querySelector('[data-sheet-direction="se"]')
          if (!start || !east) return
          if (!firstRow && east.querySelectorAll('canvas').length === 24) firstRow = performance.now()
          if (!full && document.querySelectorAll('.mb-cuts canvas').length === 96) full = performance.now()
        })
        observer.observe(document.querySelector('.mb-main')!, { childList: true, subtree: true })
        return { result: () => ({ firstRow: Math.round(firstRow - start), full: Math.round(full - start), longTasks }), disconnect: () => { observer.disconnect(); perf.disconnect() } }
      })
      await direction.selectOption('quarter')
      await expect(rows.last().locator('canvas')).toHaveCount(24)
      await expect(page.locator('.mb-cuts canvas')).toHaveCount(96)
      const largeCanvas = rows.first().locator('canvas').first()
      expect(await largeCanvas.evaluate((canvas: HTMLCanvasElement) => parseFloat(canvas.style.width))).toBe(
        4 * Number(await largeCanvas.getAttribute('width')),
      )
      const timing = await measure.evaluate((m) => { m.disconnect(); return m.result() })
      await measure.dispose()
      expect(timing.firstRow).toBeGreaterThan(0)
      expect(timing.full).toBeGreaterThanOrEqual(timing.firstRow)
      console.info('24컷 × 4방향 · 4배', timing)
      await direction.selectOption('top-down')
      await direction.selectOption('side')
      await expect(rows).toHaveCount(2)
      await expect(west.locator('canvas')).toHaveCount(24)
      expect(await rows.evaluateAll((nodes) => nodes.map((row) => row.getAttribute('data-sheet-direction')))).toEqual(['e', 'w'])
      await button('자세·동작').click()
      await expect(button('동작 관리')).toBeVisible()

      // 만들기, 이름 바꾸기, 복사, 지우기
      await button('동작 관리').click()
      const mine = page.getByRole('region', { name: '내 동작' })
      const names = () => mine.locator('.mb-name').allTextContents()
      await expect(card(largeId)).toBeVisible()
      const before = await names()
      await pick('template:humanoid-run')
      await button('복사해서 바꾸기').click()
      await page.getByLabel('동작 이름').fill('도망')
      await page.getByLabel('동작 이름').press('Enter')
      await expect.poll(async () => (await names()).sort()).toEqual([...before, '도망'].sort())
      await expect(mine.getByRole('article', { name: '도망' }).locator('.mb-cuts canvas').first()).toBeVisible()
      await button('복사해서 바꾸기').click()
      await page.getByLabel('동작 이름').press('Escape')
      await expect.poll(async () => (await names()).sort()).toEqual([...before, '도망', '도망 사본'].sort())
      await button('＋ 빈 동작').click()
      await page.getByLabel('동작 이름').press('Escape')
      await expect.poll(async () => (await names()).length).toBe(before.length + 3)
      await mine.getByRole('button', { name: '도망 사본', exact: true }).click()
      page.once('dialog', (dialog) => void dialog.accept())
      await button('지우기').click()
      await expect(mine.getByRole('article', { name: '도망 사본' })).toHaveCount(0)
      await expect(mine.getByRole('article', { name: '도망', exact: true })).toBeVisible()
    } finally { await app.close() }
  } finally { await rm(temp, { recursive: true, force: true }) }
})
