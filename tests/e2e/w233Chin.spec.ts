import { expect, test, type Page } from '@playwright/test'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { StageStore } from '../../src/core/stage'
import { poseSession } from '../../src/core/stages/motionPose'
import { planPose } from '../../src/core/stages/poseMotion'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { toStageScreen } from './stageScreen'
import { tallCopy } from './w81AssetFixture'
import { requirePrereqs } from './prereqs'

requirePrereqs('onboarding')

/** Locate the original canvas inside the cropped view from the picture's opaque pixels. */
async function pictureGrid(page: Page) {
  return page.locator('.mq-overlay').evaluate((overlay) => {
    const large = overlay.querySelector<HTMLCanvasElement>('.mq-handles canvas')!
    const small = overlay.querySelector<HTMLCanvasElement>('.mq-pixel-inset canvas')!
    const opaqueStart = (canvas: HTMLCanvasElement) => {
      const { width, height } = canvas
      const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
      let x = width, y = height
      for (let i = 0; i < width * height; i++) {
        if (pixels[i * 4 + 3] !== 255) continue
        x = Math.min(x, i % width)
        y = Math.min(y, Math.floor(i / width))
      }
      if (x === width || y === height) throw new Error('손질 그림이 비어 있습니다')
      return { x, y }
    }
    const zoom = Number(overlay.querySelector('.mq-pixel-zoom')!.textContent!.replace('배', ''))
    const at = large.getBoundingClientRect()
    const source = opaqueStart(small), shown = opaqueStart(large)
    return { zoom, left: at.left + shown.x - source.x * zoom, top: at.top + shown.y - source.y * zoom }
  })
}

test('W233 · 턱 선이 손질 그림의 칸에 맞고 끌어 놓은 줄이 저장된다', async () => {
  const { fixture, assetId, open } = await tallCopy('w233-chin', { keepMotions: true })
  const model = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), MANNEQUIN_STAGE)
  const savedRow = async () => mannequinLayer((await model.readDraft()).document)?.layer.mannequin.chinRow
  try {
    await open(async (page) => {
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('톨').click()
      const blocks = page.locator('.ws-map button[data-tab="blocks"]')
      await expect(blocks.or(page.locator('.stage-title h1')).first()).toBeVisible()
      if (await blocks.isVisible()) await blocks.click()
      else await toStageScreen(page, '모형')
      await button('모형 맞추기').click()
      const chin = button('턱 선')
      const atRow = async (row: number) => {
        await expect(chin).toHaveAttribute('title', new RegExp(`^턱 선 ${row}줄`))
        await expect(chin).toHaveText('턱')
        const grid = await pictureGrid(page)
        const box = (await chin.boundingBox())!
        expect(box.y + box.height / 2).toBeCloseTo(grid.top + (row + 1) * grid.zoom, 0)
        expect(box.x).toBeCloseTo(grid.left + 24 * grid.zoom, 0)
        expect(box.x + box.width).toBeCloseTo(grid.left + 39 * grid.zoom, 0)
        return { grid, box }
      }
      const first = await atRow(28)
      const shots = process.env.AIXEL_E2E_SHOTS
      if (shots) await page.screenshot({ path: join(shots, 'chin.png'), scale: 'css' })

      await page.setViewportSize({ width: 1500, height: 1000 })
      await button('앞').click()
      await expect.poll(async () => (await pictureGrid(page)).zoom).not.toBe(first.grid.zoom)
      const { grid, box } = await atRow(28)
      const x = box.x + box.width / 2
      const row = 30
      await page.mouse.move(x, box.y + box.height / 2)
      await page.mouse.down()
      await page.mouse.move(x, grid.top + (row + 1) * grid.zoom, { steps: 4 })
      await page.mouse.up()
      await expect.poll(savedRow).toBe(row)
      await atRow(row)
      await expect(page.locator('.mq-history')).toContainText('턱 선')
      const history = page.getByRole('group', { name: '편집 기록', exact: true })
      await history.getByRole('button', { name: '되돌리기', exact: true }).click()
      await atRow(28)
      await expect.poll(savedRow).toBeUndefined()
      await history.getByRole('button', { name: '다시 하기', exact: true }).click()
      await atRow(row)
      await expect.poll(savedRow).toBe(row)
    })
  } finally {
    await fixture.dispose()
  }
})

test('W233 · 자세 검사와 모형 시트는 확정한 모형의 치수를 함께 사용한다', async () => {
  const { fixture, assetId } = await tallCopy('w233-head')
  try {
    const session = await poseSession({ root: fixture.library.root, assetId }, { type: 'create', name: '서기', request: '' }, { resourceRoot: 'resources' })
    const kept = (await planPose(await openAsset(fixture.library, assetId), session, 0))!.pose
    expect(session.size).toBeUndefined()
    expect(kept.size).toBeUndefined()
    expect(kept.fit).toMatchObject({ body: session.fit.body, scale: session.fit.scale, rest: session.fit.rest })
  } finally {
    await fixture.dispose()
  }
})
