import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import rules from '../../resources/rules/tilesetRules.json'
import { quarterMask, quarterParts } from '../../src/core/kinds/quarterTiles'
import { tileClasses, tilesetComposed } from '../../src/core/kinds/tileReferences'
import { writeJsonAtomic } from '../../src/core/fsx'
import { assetPaths, openAsset } from '../../src/core/asset'
import { gameExportDir } from '../../src/core/gameExport'
import { TILE_PACK_PARTS } from '../../src/shared/tilePack'
import { libraryPaths, listAssetIds } from '../../src/core/library'
import { framePng } from '../../src/core/kinds/run'
import { exportTileFiles } from '../../src/core/kinds/tileExport'
import { rejectedTileCells } from '../../src/core/kinds/tileProtection'
import { registerBuiltinMethods } from '../../src/core/methods'
import { createPalette, readPalette } from '../../src/core/palette'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates, confirmStage, pickCandidate } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument, reference } from '../../src/core/stages/pictures'
import { stageArtifactsOf, versionRef } from '../../src/core/stages/state'
import { readTileWorkspace } from '../../src/core/stages/tileWorkspace'
import type { StageTarget } from '../../src/shared/stages'
import { TILE_KIND_BUNDLE_FILES, wallSlots, type FrontWallSettings, type TilesetSettings, type WallSettings } from '../../src/shared/tileKinds'
import { inPanel, openNewAsset, openPart, pickIn } from './newAsset'
import { prepareFakeAi, prepareTaskFixture, writeDrawnMaterials } from './taskFixture'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const colors = ['#a0a0a0', '#808080', '#606060']
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function workspace(fixture: Awaited<ReturnType<typeof prepareTaskFixture>>, env?: Record<string, string>, pythonPath = process.env.AIXEL_TEST_PYTHON) {
  await mkdir(fixture.userData)
  await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({
    agyDraw: false, pythonPath
  }))
  return electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...env } })
}

async function openTask(page: Page, name: RegExp) {
  await openStage(page, name)
}

test('E01 · 재질 사각형 이동, 3×3 동시 칠하기, 한 쌍 이음새와 되돌리기', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('재질 작업 화면')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const { root } = fixture.library
    const { asset } = await createKindAsset({ root, name: '여울빛 바닥', request: '청회색 벽돌', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
    const target = (stageId: string): StageTarget => ({ root, assetId: asset.meta.assetId, stageId })
    const swatch = blankImage(22, 22)
    const piece = blankImage(16, 16)
    for (let y = 0; y < 22; y++) for (let x = 0; x < 22; x++) setPixel(swatch, x, y, x < 16 ? colors[0] : colors[1])
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(piece, x, y, colors[0])
    const [design] = await appendDesignCandidates(target('01-design'), [{ bytes: encodePng(swatch), runId: 'design', tool: 'codex' }])
    const picked = await pickCandidate(target('01-design'), design.id)
    if (!picked.draft) throw new Error('재질 시안을 골라야 합니다.')
    await confirmStage(target('01-design'), picked.draft.documentHash)
    const designVersion = (await new StageStore<PixelDocument>(asset, '01-design').latestVersion())!
    const doc = pixelDocument(16, 16, colors, await asset.blobs.put(encodePng(piece), 'png'))
    doc.layers.push(reference('swatch', '견본', await asset.blobs.put(encodePng(swatch), 'png'), false))
    const store = new StageStore<PixelDocument>(asset, '02-pixel')
    const input = { assetId: asset.meta.assetId, stageId: '01-design', version: designVersion.version, hash: designVersion.documentHash }
    await store.replaceDraft(doc, 'human', { inputs: [input], startedFrom: input }, null)
    app = await workspace(fixture)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1400, height: 920 })
    const session = await page.context().newCDPSession(page)
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 920, deviceScaleFactor: 1.25, mobile: false })
    await button(page, '여울빛 바닥').click()
    if (!(await currentStage(page).innerText()).includes('픽셀')) await openTask(page, /^픽셀/)
    await button(page, '사각형 옮기기').click()
    const crop = page.getByLabel('재질 자동 사각형')
    await crop.click({ position: { x: 47, y: 52 } })
    await expect.poll(async () => (await store.readDraft()).document.materialCrop).toEqual({ x: 0, y: 0 })
    // Grabbing the center moves the existing rectangle by two cells.
    const box = await crop.boundingBox()
    if (!box) throw new Error('재질 견본을 볼 수 없습니다.')
    await page.mouse.move(box.x + 42, box.y + 42)
    await page.mouse.down()
    await page.mouse.move(box.x + 52, box.y + 47)
    await page.mouse.up()
    await expect.poll(async () => (await store.readDraft()).document.materialCrop).toEqual({ x: 2, y: 1 })
    await button(page, '픽셀 칠하기').click()
    await page.getByLabel('반복 보기').selectOption('3')
    await button(page, colors[2]).click()
    const referenceWindow = page.getByRole('region', { name: '시안 창' })
    await expect(referenceWindow.locator('img')).toHaveCount(9)
    await expect(referenceWindow.locator('.reference-fit').first()).toBeVisible()
    if (process.env.AIXEL_REFVIEW_SHOTS) {
      const { data } = await session.send('Page.captureScreenshot', { format: 'png' })
      await writeFile(join(process.env.AIXEL_REFVIEW_SHOTS, 'material-repeat.png'), Buffer.from(data, 'base64'))
    }
    const repeat = page.getByLabel('재질 3×3 반복')
    await expect.poll(() => repeat.evaluate((element) => [devicePixelRatio, (element as HTMLCanvasElement).width, element.getBoundingClientRect().width])).toEqual([1.25, 300, 240])
    const sample = (x: number, y: number) => repeat.evaluate((element, point) => {
      const canvas = element as HTMLCanvasElement
      return Array.from(canvas.getContext('2d')!.getImageData(point.x, point.y, 1, 1).data)
    }, { x, y })
    const rgb = (x: number, y: number) => sample(Math.floor((x + 0.65) * 6.25), Math.floor((y + 0.65) * 6.25))
    await repeat.click({ position: { x: 5 * 20 + 1, y: 5 * 20 + 1 } })
    for (const [x, y] of [[4, 4], [20, 20], [36, 36]]) await expect.poll(() => rgb(x, y)).toEqual([96, 96, 96, 255])
    const edges = [[124, 129], [125, 129], [129, 124], [129, 125]]
    const readEdges = () => Promise.all(edges.map(([x, y]) => sample(x, y)))
    await expect.poll(async () => (await readEdges()).map(([red]) => red)).toEqual([160, 96, 160, 96])
    const grid = page.locator('.tw-grid')
    const gridOffsets = () => grid.evaluate((element) => {
      const ctx = (element as HTMLCanvasElement).getContext('2d')!
      return [true, false].map((horizontal) => {
        const painted = Array.from({ length: 5 }, (_, i) => i + 123)
          .filter((at) => ctx.getImageData(horizontal ? at : 129, horizontal ? 129 : at, 1, 1).data[3] > 0)
        return (painted[0] + painted[painted.length - 1] + 1) / 2 - 125
      })
    })
    if (process.env.AIXEL_GRID_SHOTS) {
      const box = await repeat.boundingBox()
      if (!box) throw new Error('재질 반복을 볼 수 없습니다.')
      const phase = process.env.AIXEL_GRID_PHASE ?? 'after'
      const { data } = await session.send('Page.captureScreenshot', { format: 'png', clip: { ...box, scale: 1 } })
      await writeFile(join(process.env.AIXEL_GRID_SHOTS, `grid-tile-${phase}.png`), Buffer.from(data, 'base64'))
      console.log(`${phase} material-repeat 5 1.25 1400x920 ${(await gridOffsets()).join(' ')}`)
    }
    await expect.poll(gridOffsets).toEqual([0, 0])
    const toggleGrid = async () => {
      await button(page, '보기').click()
      await page.getByRole('menuitemcheckbox', { name: '격자', exact: true }).click()
    }
    await toggleGrid()
    await expect.poll(async () => (await readEdges()).map(([red]) => red)).toEqual([160, 96, 160, 96])
    await expect(grid).toHaveCount(0)
    await toggleGrid()
    await repeat.click({ position: { x: 2, y: 5 * 6 + 2 } })
    await expect(page.locator('.ws-note')).toContainText('보호 칸')
    await button(page, '가로 쌍 고치기').click()
    await repeat.click({ position: { x: 2, y: 5 * 6 + 2 } })
    for (const x of [0, 15, 16, 31, 32, 47]) await expect.poll(() => rgb(x, 6)).toEqual([96, 96, 96, 255])
    await button(page, '되돌리기').click()
    await expect.poll(() => rgb(0, 6)).toEqual([160, 160, 160, 255])
    await expect.poll(() => rgb(4, 4)).toEqual([96, 96, 96, 255])

    await button(page, '픽셀 칠하기').click()
    await session.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1.25, mobile: false })
    for (let i = 0; i < 19; i++) {
      await button(page, '보기').click()
      await page.getByRole('menuitem', { name: '확대', exact: true }).click()
    }
    const surface = page.locator('.tw-drawing')
    await expect(surface).toHaveCSS('width', '1152px')
    await expect.poll(async () => Number(await repeat.getAttribute('width'))).toBeLessThan(1440)
    await page.evaluate(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      const original = CanvasRenderingContext2D.prototype.fillRect
      document.body.dataset.gridDraws = '0'
      CanvasRenderingContext2D.prototype.fillRect = function (x, y, width, height) {
        if (this.canvas.matches('.tw-grid')) {
          document.body.dataset.gridDraws = String(Number(document.body.dataset.gridDraws) + 1)
        }
        original.call(this, x, y, width, height)
      }
    })
    const moveWindow = referenceWindow.getByRole('button', { name: '시안 창 옮기기' })
    await button(page, '시안 창 위치와 크기 조절').click()
    const windowStart = (await moveWindow.boundingBox())!
    await page.evaluate(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      document.body.dataset.gridDraws = '0'
    })
    await page.mouse.move(windowStart.x + 20, windowStart.y + 12)
    await page.mouse.down()
    await page.mouse.move(windowStart.x - 24, windowStart.y + 30, { steps: 4 })
    await expect(page.locator('body')).toHaveAttribute('data-grid-draws', '0')
    await page.mouse.up()
    await button(page, '시안 창 위치와 크기 조절').click()
    await page.evaluate(async () => {
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      document.body.dataset.gridDraws = '0'
    })
    const start = (await surface.boundingBox())!
    const end = { x: start.x + 8.5 * 24, y: start.y + 5.5 * 24 }
    await page.mouse.move(start.x + 5.5 * 24, end.y)
    await page.mouse.down()
    await page.mouse.move(end.x, end.y, { steps: 4 })
    await expect.poll(() => repeat.evaluate((node, { x, y }) => {
      const canvas = node as HTMLCanvasElement
      const box = canvas.getBoundingClientRect()
      return Array.from(canvas.getContext('2d')!
        .getImageData(Math.floor(x * devicePixelRatio) - Math.round(box.x * devicePixelRatio),
          Math.floor(y * devicePixelRatio) - Math.round(box.y * devicePixelRatio), 1, 1).data)
    }, end)).toEqual([96, 96, 96, 255])
    await expect(page.locator('body')).toHaveAttribute('data-grid-draws', '0')
    await page.mouse.up()
    const pixel = await store.commitVersion('human')
    const clean = new StageStore<PixelDocument>(asset, '03-clean')
    const pin = versionRef(asset, pixel)
    await clean.replaceDraft(doc, 'human', { inputs: [pin], startedFrom: pin }, null)
    const cleanVersion = await clean.commitVersion('human')
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    const cleanPin = versionRef(asset, cleanVersion)
    await touch.replaceDraft(doc, 'human', { inputs: [cleanPin], startedFrom: cleanPin }, null)
    for (const stage of ['03-clean', '04-touch']) {
      expect(await readTileWorkspace(target(stage))).toMatchObject({
        crop: null, referenceCrop: { x: 2, y: 1, width: 22, height: 22 }
      })
    }
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('E02 · 벽의 막힌 후보는 별도로 손질하고 검사한 뒤 받아야 저장됨', async () => wallCandidate())
test('E02 · 앱을 옮긴 뒤 현재 경로의 스크립트로 다시 검사한다', async () => wallCandidate('moved'))
test('E02 · Python 경로를 생략한 기록은 python3과 비교한다', async () => wallCandidate('default'))

async function wallCandidate(legacy?: 'moved' | 'default') {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '벽 검사에 Python이 필요합니다')
  test.setTimeout(60_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('벽 세트 작업 화면')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const { root } = fixture.library
    const wall: WallSettings = { view: 'quarter', tileSize: 16, height: 1, layout: 6, actor: null }
    const { asset } = await createKindAsset({ root, name: '종탑 벽', request: '회색 벽', gameId: null, settings: { kind: 'wall', wall } })
    const { width, height, boxes } = wallSlots(wall)
    const image = blankImage(width, height)
    for (const [px, py] of boxes) for (let x = 0; x < 16; x++) {
      const first = Math.max(0, 3 - Math.floor(Math.min(x, 15 - x) / 2))
      const last = 7 - first
      for (let y = first; y <= last + 16; y++) setPixel(image, px + x, py + y, colors[y <= last ? 0 : x < 8 ? 1 : 2])
    }
    const hole = { x: boxes[0][0] + 3, y: boxes[0][1] + 12 }
    const otherHole = { x: boxes[0][0] + 4, y: boxes[0][1] + 12 }
    const joinHole = { x: boxes[0][0] + 7, y: boxes[0][1] + 12 }
    const outside = { x: 1, y: 1 }
    const ridge = [2, 3, 4].map((x) => ({ x: boxes[0][0] + x, y: boxes[0][1] + 16 }))
    const middle = ridge[1]
    setPixel(image, hole.x, hole.y, null)
    setPixel(image, otherHole.x, otherHole.y, null)
    image.data[(joinHole.y * width + joinHole.x) * 4 + 3] = 128
    setPixel(image, outside.x, outside.y, colors[1])
    ridge.forEach(({ x, y }) => setPixel(image, x, y, colors[2]))
    const doc = pixelDocument(width, height, colors, await asset.blobs.put(encodePng(image), 'png'))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(doc, 'human')
    const version = await touch.commitVersion('human')
    // Load an old 04 version with an off-palette ridge cell, which today's confirmation would catch.
    setPixel(image, middle.x, middle.y, '#505050')
    const oldDocument = pixelDocument(width, height, colors, await asset.blobs.put(encodePng(image), 'png'))
    const published = { ...version, document: oldDocument, documentHash: documentHash(oldDocument) }
    await writeFile(join(touch.dir, 'versions', `v${version.version}.json`), JSON.stringify(published))
    await touch.replaceDraft(oldDocument, 'human', { inputs: [], startedFrom: null }, await touch.readDraft())
    const finish = new StageStore<PixelDocument>(asset, '05-wall')
    const runFolder = join(asset.dir, 'runs')
    const old = join(dirname(fixture.userData), 'old-python')
    await writeFile(old, `#!/bin/sh\nexec "${process.env.AIXEL_TEST_PYTHON}" "$@"\n`, { mode: 0o755 })
    app = await workspace(fixture, undefined, old)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1400, height: 920 })
    await button(page, '종탑 벽').click()
    if (!(await currentStage(page).innerText()).includes('마무리')) await openTask(page, /^마무리/)
    const before = await finish.hasDraft() ? documentHash((await finish.readDraft()).document) : null
    await button(page, '실행').click()
    await button(page, '문제 칸 손질').click({ timeout: 30_000 })
    await expect(page.locator('.ws-state')).toHaveText('후보 손질 중')
    const room = page.getByAltText('인물을 세운 견본 방')
    await button(page, '견본 방').click()
    const marks = () => room.evaluate(async (element) => {
      const image = element as HTMLImageElement
      await image.decode()
      const canvas = document.createElement('canvas')
      canvas.width = image.naturalWidth
      canvas.height = image.naturalHeight
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(image, 0, 0)
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height)
      return data.some((r, i) => i % 4 === 0 && r === 255 && data[i + 1] === 76 && data[i + 2] === 148)
    })
    await expect.poll(marks).toBe(true)
    await button(page, '조각 시트').click()
    const draftHash = async () => await finish.hasDraft() ? documentHash((await finish.readDraft()).document) : null
    expect(await draftHash()).toBe(before)
    const [runId] = (await readdir(runFolder)).filter((value) => /^\d{14}-/.test(value))
    const reply = await page.evaluate((id) => window.aixelRuns.runResult(id), runId)
    if (!reply.ok || !reply.result?.tileRepair) throw new Error('후보 손질본을 읽지 못했습니다.')
    const { aiHash, tileRepair } = reply.result
    if (legacy) {
      await app.close()
      const path = join(runFolder, runId, 'prepared.json')
      const saved = JSON.parse(await readFile(path, 'utf8'))
      const moved = join(fixture.userData, 'old-app')
      if (legacy === 'moved') saved.resourceRoot = moved
      else delete saved.pythonPath
      await writeJsonAtomic(path, saved)
      await writeJsonAtomic(join(fixture.userData, 'stage-settings.json'), { agyDraw: false, pythonPath: process.env.AIXEL_TEST_PYTHON })
      app = await electron.launch(fixture.launch)
      const reopened = await app.firstWindow()
      await button(reopened, '종탑 벽').click()
      const checked = await reopened.evaluate((request) => window.aixelRuns.repairTile(request), {
        runId, hash: aiHash, action: { kind: 'check' as const }
      })
      if (!checked.ok) throw new Error(checked.error)
      const notice = checked.result?.tileRepair?.pythonNotice
      expect(notice).toContain(legacy === 'moved' ? moved + ' → ' + process.cwd() : 'python3 → ' + process.env.AIXEL_TEST_PYTHON)
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(saved)
      return
    }
    const cut = tileRepair.work.cuts[0].id
    const protectedCell = { ...joinHole, y: joinHole.y + 1, color: colors[1] }
    const refused = await page.evaluate((request) => window.aixelRuns.repairTile(request), {
      runId, hash: aiHash, action: { kind: 'paint' as const, cut, cells: [{ ...joinHole, color: colors[1] }] }
    })
    expect(refused).toEqual(expect.objectContaining({ ok: false, error: expect.stringContaining('보호 칸') }))
    const outsideCheck = await page.evaluate((request) => window.aixelRuns.repairTile(request), {
      runId, hash: aiHash, action: { kind: 'paint' as const, cut, repairProtected: true as const, cells: [protectedCell] }
    })
    expect(outsideCheck).toEqual(expect.objectContaining({ ok: false, error: expect.stringContaining('검사에 나온 보호 칸') }))
    await page.locator('.ws-checks-btn').click()
    const checks = page.getByRole('dialog', { name: '검사 목록' })
    await expect(checks).toContainText(/투명|구멍|조각/)
    await button(page, '닫기').click()
    await button(page, colors[1]).click()
    const sheet = page.getByLabel('픽셀 작업 캔버스')
    await sheet.click({ position: { x: hole.x * 5 + 2, y: hole.y * 5 + 2 } })
    await expect.poll(async () => {
      const read = await page.evaluate((id) => window.aixelRuns.runResult(id), runId)
      return read.ok ? read.result?.aiHash : null
    }).not.toBe(aiHash)
    expect(await draftHash()).toBe(before)
    expect(documentHash((await touch.readDraft()).document)).toBe(published.documentHash)
    await button(page, '구멍 메우기').click()
    await expect(page.getByRole('img', { name: '메우기 전' })).toBeVisible()
    await button(page, '견본 방').click()
    await expect.poll(marks).toBe(true)
    await unlink(old)
    await writeJsonAtomic(join(fixture.userData, 'stage-settings.json'), { agyDraw: false, pythonPath: process.env.AIXEL_TEST_PYTHON })
    await button(page, '다시 검사').click()
    const notice = page.getByText(/실행 때와 다른 Python으로 다시 검사/)
    await expect(notice).toBeVisible()
    await expect(notice).toContainText(`${old} → ${process.env.AIXEL_TEST_PYTHON}`)
    expect(JSON.parse(await readFile(join(runFolder, runId, 'prepared.json'), 'utf8')).pythonPath).toBe(old)
    await expect(button(page, '보호 칸 고치기')).toBeEnabled()
    await expect(button(page, '받기')).toHaveCount(0)
    await button(page, '보호 칸 고치기').click()
    await expect(sheet).toHaveAttribute('data-mode', 'protected-repair')
    const repair = join(runFolder, runId, 'tile-repair.json')
    const edits = async () => JSON.parse(await readFile(repair, 'utf8')).wallProtectedEdits ?? []
    for (const [index, point] of [joinHole, outside, middle].entries()) {
      await expect(sheet).toHaveAttribute('data-mode', 'protected-repair')
      await sheet.click({ position: { x: point.x * 5 + 2, y: point.y * 5 + 2 } })
      await expect.poll(async () => (await edits()).length).toBe(index + 1)
    }
    await expect(button(page, '보호 칸 고치기')).toHaveCount(0)
    await button(page, '견본 방').click()
    await expect.poll(marks).toBe(false)
    await button(page, '다시 검사').click()
    await expect(button(page, '받기')).toBeEnabled()
    await button(page, '받기').click()
    await expect.poll(async () => (await finish.readDraft()).document.finish?.kind).toBe('wall')
    const final = (await finish.readDraft()).document
    const finished = decodePng(await framePng(asset, final, final.frames[0].id))
    expect(pixelAt(finished, otherHole.x, otherHole.y)).toBe(colors[1])
    expect(pixelAt(finished, joinHole.x, joinHole.y)).toBe(colors[1])
    expect(pixelAt(finished, outside.x, outside.y)).toBeNull()
    expect(await edits()).toMatchObject([
      { frameId: cut, cells: [{ ...joinHole, before: '#80808080', after: colors[1] }] },
      { frameId: cut, cells: [{ ...outside, before: colors[1], after: null }] },
      { frameId: cut, cells: [{ ...middle, before: '#505050', after: colors[1] }] }
    ])
    expect(pixelAt(finished, 0, 0)).toBeNull()
    await button(page, '견본 방').click()
    await expect(room).toBeVisible()
    const savedRoom = await room.getAttribute('src')
    await button(page, '조각 시트').click()
    await button(page, colors[2]).click()
    await sheet.click({ position: { x: hole.x * 5 + 2, y: hole.y * 5 + 2 } })
    await expect.poll(async () => documentHash((await finish.readDraft()).document)).not.toBe(documentHash(final))
    await button(page, '견본 방').click()
    await expect(room).not.toHaveAttribute('src', savedRoom!)

    // The finishing workspace automatically rechecks the saved edit.
    await expect.poll(async () => {
      const current = (await finish.readDraft()).document
      const saved = await stageArtifactsOf(asset, '05-wall', current)
      return saved?.checks.find(({ id }) => id === 'alpha')?.ok
    }).toBe(true)
    const checked = (await finish.readDraft()).document
    const freshPieces = (await stageArtifactsOf(asset, '05-wall', checked))?.kind?.wallPieces
    if (final.finish?.kind !== 'wall' || !freshPieces) throw new Error('벽 조각을 읽지 못했습니다.')
    expect(freshPieces.high.hash).not.toBe(final.finish.pieces?.high.hash)
    expect(pixelAt(decodePng(await framePng(asset, checked)), hole.x, hole.y)).toBe(colors[2])
    expect(documentHash((await touch.readDraft()).document)).toBe(published.documentHash)
    expect(final.tileMortar?.[cut]).toEqual(expect.arrayContaining(ridge.map(({ x, y }) => y * width + x)))
    const ends = [ridge[0], ridge[2]]
    const proposed = ends.map((point) => ({ ...point, before: colors[2], after: colors[1] }))
    expect(await rejectedTileCells(asset, checked, cut, checked.layers[0].id, proposed, { painted: ends })).toEqual(proposed)
    await button(page, '되돌리기').click()
    await expect.poll(draftHash).toBe(documentHash(final))
    await button(page, '다시 하기').click()
    await expect.poll(draftHash).toBe(documentHash(checked))
    const savedVersion = await finish.commitVersion('human')
    const exported = await exportTileFiles(asset, savedVersion, { kind: 'wall', wall }, final.finish,
      { resourceRoot: process.cwd(), workRoot: runFolder })
    expect(exported.files.find(({ path }) => path === TILE_KIND_BUNDLE_FILES.wall.high)?.bytes).toEqual(await asset.blobs.get(freshPieces.high))
  } finally {
    await app?.close()
    await fixture.dispose()
  }
}

test('E03 · 타일셋의 두 시작 방식, 47번째 조각과 쿼터뷰 움직임', async () => {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '타일과 움직임 굽기에 Python이 필요합니다')
  test.setTimeout(90_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('타일셋 작업 화면')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const { root } = fixture.library
    const materials = await Promise.all(['풀밭', '샘물'].map(async (name, n) => {
      const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
        settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
      const image = blankImage(16, 16)
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, n ? colors[1 + Number(x >= 4 && x < 12 && y >= 4 && y < 12)] : colors[0])
      const doc = pixelDocument(16, 16, colors, await asset.blobs.put(encodePng(image), 'png'))
      doc.finish = { kind: 'material', route: 'drafts', swatch: null }
      const stage = new StageStore<PixelDocument>(asset, '05-material')
      await stage.createDraft(doc, 'human')
      return { assetId: asset.meta.assetId, version: versionRef(asset, await stage.commitVersion('human')) }
    }))
    // Reopen a saved legacy quarter-view request. New quarter-view assets are tested below.
    await createKindAsset({ root, name: '합성 샘터', request: '풀밭과 샘물 경계', gameId: null,
      settings: { kind: 'tileset', tileset: { tileSize: 16, view: 'quarter', layout: 47,
        upper: { source: 'asset', assetId: materials[0].assetId }, lower: { source: 'asset', assetId: materials[1].assetId } } },
      assetInputs: materials.map((material, i) => ({ ...material, slot: i === 0 ? 'upper' : 'lower' })) })
    const words: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16,
      upper: { source: 'words', description: '풀' }, lower: { source: 'words', description: '물' } }
    const { asset: wordsAsset } = await createKindAsset({ root, name: '글로 만드는 섬', request: '풀밭에 둘러싸인 샘물', gameId: null,
      settings: { kind: 'tileset', tileset: words } })
    const fake = await prepareFakeAi(dirname(fixture.userData))
    // W107: one 시안 is two pictures, 위 재질 then 아래 재질, joined by the app.
    const designFiles = await writeDrawnMaterials(dirname(fixture.userData), [['#5aa050', '#3c8c3c'], ['#3c64b4', '#2850a0']])
    await fake.setPlan({ designFiles, waitBeforeOutputMs: 3_000 })
    app = await workspace(fixture, fake.env)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    await button(page, '글로 만드는 섬').click()
    await expect(page.getByLabel('합성 견본 방')).toHaveCount(0)
    await button(page, '시안 받기').click()
    await expect(page.locator('.ws-note')).toContainText('시간도 약 두 배 걸립니다')
    await button(page, '시안 1').click({ timeout: 30_000 })
    await button(page, '시안 1로 확정').click()
    await expect(page.locator('.ws-state')).toHaveText('확정함')
    expect(await new StageStore<PixelDocument>(wordsAsset, '01-design').latestVersion()).toMatchObject({ version: 1 })
    await page.getByRole('button', { name: '라이브러리', exact: true }).click()
    await button(page, '합성 샘터').click()
    await expect(page.getByLabel('합성 견본 방')).toBeVisible()
    await page.getByRole('button', { name: /^경계 보정/ }).click()
    await expect(page.getByRole('img', { name: '경계 보정 전' })).toBeVisible()
    await page.getByRole('button', { name: /^시안 1로 확정/ }).click()
    for (const step of ['픽셀', '정리', '손질', '마무리']) {
      await expect(page.locator('.ws-state')).toHaveText('확정함')
      await page.locator('button.ws-next').filter({ hasText: '다음 단계로' }).click()
      await expect(currentStage(page)).toContainText(step)
      if (step === '픽셀' || step === '마무리') await button(page, '실행').click()
      if (step !== '손질') await button(page, '받기').click({ timeout: 30_000 })
      if (step === '마무리') {
        await expect(page.getByLabel('쿼터뷰 견본 방')).toBeVisible()
        // W82 Tkind: 조각은 견본 방 옆 격자에, 견본 방 쓰임은 조각마다(title)와 격자 아래 줄에.
        await expect(page.getByText('조각 47장 · 8 × 6칸 · 빈칸 1개', { exact: true })).toBeVisible()
        await expect(button(page, '빈칸 · 아래 바탕')).toBeVisible()
        await expect(button(page, '조각 1')).toHaveAttribute('title', /방에서 \d+곳/)
        const room = page.getByLabel('쿼터뷰 견본 방')
        const isolated = { x: (8 - 5 + rules.island.length - 1) * 8 + 8, y: (8 + 5) * 4 + 4 }
        await expect.poll(() => room.evaluate((element, { x, y }) => {
          const canvas = element as HTMLCanvasElement
          return Array.from(canvas.getContext('2d')!.getImageData(x, y, 1, 1).data)
        }, isolated)).toEqual([160, 160, 160, 255])
        const scale = await room.evaluate((element) => (element as HTMLCanvasElement).clientWidth / (element as HTMLCanvasElement).width)
        await button(page, '조각 2').click()
        await room.click({ position: { x: (isolated.x + 0.5) * scale, y: (isolated.y + 0.5) * scale } })
        await expect(button(page, '조각 1')).toHaveAttribute('aria-pressed', 'true')
        await expect(page.locator('.tw-piece-line')).toContainText('조각 1 · 방에서')
        await button(page, '타일 보기').click()
        const tile = button(page, '조각 47')
        await tile.click()
        await expect(tile).toHaveAttribute('aria-pressed', 'true')
        await expect(tile).toBeInViewport()
        await expect(page.getByLabel('픽셀 작업 캔버스')).toHaveAttribute('height', '8')
      }
      await page.getByRole('button', { name: /^1판으로 확정/ }).click()
    }
    await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
    await page.getByRole('menuitem', { name: '작업 값·실행' }).click()
    const settings = page.getByRole('dialog', { name: '작업 값·실행' })
    await settings.getByRole('button', { name: '흐르는 물', exact: true }).click()
    await settings.getByRole('button', { name: '닫기' }).click()
    await button(page, '다음 단계로').click()
    await expect(currentStage(page)).toContainText('움직임')
    await button(page, '실행').click()
    await expect(page.locator('.ws-state')).toHaveText('결과 확인')
    const moving = page.getByRole('img', { name: '움직이는 쿼터뷰 타일' })
    await expect(moving).toBeVisible()
    await button(page, '받기').click({ timeout: 30_000 })
    await page.locator('.ws-top').getByRole('button', { name: '편집', exact: true }).click()
    await page.getByRole('menuitem', { name: '작업 값·실행' }).click()
    await settings.getByRole('group', { name: '컷 수' }).getByRole('button', { name: '4컷' }).click()
    const loop = settings.getByRole('textbox', { name: '한 바퀴 시간' })
    await loop.fill('600')
    await loop.press('Enter')
    await settings.getByRole('button', { name: '닫기' }).click()
    await expect(page.locator('.wt-ms')).toHaveText(['150ms', '150ms', '150ms', '150ms'])
    await expect(moving).toBeVisible()
    await page.locator('.wt-cut').filter({ hasText: /^3컷/ }).click()
    await expect.poll(() => moving.evaluate((element) => getComputedStyle(element).backgroundPositionY)).toBe('66.6667%')
    await button(page, '타일 보기').click()
    await expect.poll(() => moving.evaluate((element) => getComputedStyle(element).backgroundPositionY)).toBe('66.6667%')
    await expect(page.locator('.wt-ms')).toHaveText(['150ms', '150ms', '150ms', '150ms'])
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

const roomVariant = (page: Page, side: '위' | '아래') => page.getByRole('group', { name: `${side} 재질`, exact: true })
  .getByRole('button', { name: `${side} 변형 1`, exact: true })

async function withVariantRoom(check: (page: Page, room: Locator, clickCell: (column: number, row?: number) => Promise<void>) => Promise<void>,
  emptyLower = false) {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('타일셋 변형 배치')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const tileset: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 47,
      upper: { source: 'words', description: '풀' }, lower: emptyLower ? { source: 'empty' } : { source: 'words', description: '물' } }
    const { asset } = await createKindAsset({ root: fixture.library.root, name: '변형 샘터', request: '풀과 물', gameId: null,
      settings: { kind: 'tileset', tileset } })
    const piece = (color: string, variant = false) => {
      const image = blankImage(16, 16)
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        setPixel(image, x, y, variant && x > 4 && x < 12 && y > 4 && y < 12 ? colors[2] : color)
      }
      return image
    }
    const lower = emptyLower ? blankImage(16, 16) : piece(colors[1])
    const { image: island } = tilesetComposed(tileset, piece(colors[0]), lower)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(island.width, island.height, colors, await asset.blobs.put(encodePng(island), 'png')), 'human')
    await touch.commitVersion('human')

    const sheet = pixelDocument(16, 16, colors)
    const layer = sheet.layers[0]
    if (layer.kind !== 'pixel') throw new Error('몸 레이어가 없습니다.')
    for (let i = 1; i <= 50; i++) {
      const image = emptyLower && (i === 48 || i === 50) ? lower : piece(colors[i % 2], i >= 49)
      const id = `f${i}`
      sheet.frames[i - 1] = { id, durationMs: 100 }
      layer.cels[id] = { image: await asset.blobs.put(encodePng(image), 'png'), x: 0, y: 0, z: 0 }
    }
    sheet.finish = { kind: 'tileset', tiles: sheet.frames.slice(0, 47).map(({ id }) => id), lower: 'f48',
      variants: { upper: ['f49'], lower: ['f50'] }, weights: { upper: [1, 1], lower: [1, 1] }, harmonized: null }
    await new StageStore<PixelDocument>(asset, '05-tileset').createDraft(sheet, 'human')

    app = await workspace(fixture)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    await button(page, '변형 샘터').click()
    if (!(await currentStage(page).innerText()).includes('마무리')) await openTask(page, /^마무리/)
    const room = page.getByLabel('타일셋 견본 방')
    await expect(room).toBeVisible()
    const scale = await room.evaluate((element) => (element as HTMLCanvasElement).clientWidth / (element as HTMLCanvasElement).width)
    await check(page, room, (column, row = 0) => room.click({
      position: { x: (8 + column * 16) * scale, y: (8 + row * 16) * scale }
    }))
  } finally {
    await app?.close()
    await fixture.dispose()
  }
}

const roomPixel = (room: Locator, column: number, row = 0) => room.evaluate((element, { x, y }) => {
  return [...(element as HTMLCanvasElement).getContext('2d')!.getImageData(x, y, 1, 1).data]
}, { x: 8 + column * 16, y: 8 + row * 16 })

test('E04 · 견본 방에 아직 쓰이지 않은 위·아래 재질 변형 배치', async () => {
  await withVariantRoom(async (page, room, clickCell) => {
    const arrange = button(page, '칸 배치')
    await arrange.click()
    for (const [index, side] of (['위', '아래'] as const).entries()) {
      const use = roomVariant(page, side)
      await expect(use).toHaveAttribute('title', /방에서 0곳/)
      await use.click()
      await expect(use).toHaveAttribute('aria-pressed', 'true')
      await expect(button(page, '픽셀 칠하기')).toBeDisabled()
      await expect(arrange).toBeEnabled()
      await expect(room).toHaveAttribute('data-mode', 'arrange')
      await clickCell(index)
      await expect(use).toHaveAttribute('title', /방에서 1곳/)
    }
  })
})

test('E04 · 배치한 변형을 지운 뒤에도 클릭한 칸만 바뀜', async () => {
  await withVariantRoom(async (page, room, clickCell) => {
    const original = [160, 160, 160, 255]
    const variantPixel = [96, 96, 96, 255]
    await expect.poll(() => roomPixel(room, 0)).toEqual(original)
    await button(page, '칸 배치').click()
    const upper = roomVariant(page, '위')
    await upper.click()
    await clickCell(0)
    await expect.poll(() => roomPixel(room, 0)).toEqual(variantPixel)
    await button(page, '지우기').click()
    await expect(upper).toHaveCount(0)
    await expect(button(page, '칸 배치')).toBeEnabled()
    await expect.soft.poll(() => roomPixel(room, 0)).toEqual(original)

    await roomVariant(page, '아래').click()
    await clickCell(1)
    await expect.poll(async () => [await roomPixel(room, 0), await roomPixel(room, 1)]).toEqual([original, variantPixel])
  })
})

test('E04 · 타일 보기에서 클릭해도 견본 방 배치가 유지됨', async () => {
  await withVariantRoom(async (page, room, clickCell) => {
    const upper = roomVariant(page, '위')
    await upper.click()
    await button(page, '칸 배치').click()
    await button(page, '타일 보기').click()
    await page.getByLabel('픽셀 작업 캔버스').click()
    await button(page, '견본 방').click()
    await expect(upper).toHaveAttribute('title', /방에서 0곳/)
    await expect(room).toHaveAttribute('data-mode', 'arrange')
    await clickCell(0)
    await expect(upper).toHaveAttribute('title', /방에서 1곳/)
  })
})

test('E04 · 투명한 아래 변형을 놓은 칸도 다시 바꿀 수 있음', async () => {
  await withVariantRoom(async (page, room, clickCell) => {
    await expect.poll(async () => (await roomPixel(room, 2, 1))[3]).toBe(255)
    await button(page, '칸 배치').click()
    const lower = roomVariant(page, '아래')
    await lower.click()
    await clickCell(2, 1)
    await expect(lower).toHaveAttribute('title', /방에서 1곳/)
    await expect.poll(() => roomPixel(room, 2, 1)).toEqual([0, 0, 0, 0])
    const upper = roomVariant(page, '위')
    await upper.click()
    await clickCell(2, 1)
    await expect(upper).toHaveAttribute('title', /방에서 1곳/)
    await expect(lower).toHaveAttribute('title', /방에서 0곳/)
    await expect.poll(() => roomPixel(room, 2, 1)).toEqual([96, 96, 96, 255])
  }, true)
})

test('W82 · 글로 요청한 타일셋: 픽셀 실행 실패의 이유와 다음 행동, 다른 시안으로 성공', async () => {
  const python = process.env.AIXEL_TEST_PYTHON
  test.skip(!python, '시안 그림과 픽셀 실행에 Python이 필요합니다')
  test.setTimeout(180_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('글로 요청한 타일셋')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const { root } = fixture.library
    // 시안 1 is an older one the AI drew as a whole island (python/tests/w82_ai_pictures.py), its patch off its slot. 시안 2
    // is asked for now: two materials the app joins (W107).
    const pictures = dirname(fixture.userData)
    execFileSync(python!, ['python/tests/w82_ai_pictures.py', pictures])
    const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 47,
      upper: { source: 'words', description: '풀밭' }, lower: { source: 'words', description: '호수' } }
    const { asset } = await createKindAsset({ root, name: '글 섬', request: '호수에 둘러싸인 풀밭', gameId: null, settings: { kind: 'tileset', tileset: settings } })
    await appendDesignCandidates({ root, assetId: asset.meta.assetId, stageId: '01-design' }, [{ file: join(pictures, 'bad.png'), tool: 'codex' }])
    const fake = await prepareFakeAi(pictures)
    app = await workspace(fixture, fake.env)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    await button(page, '글 섬').click()
    await button(page, '시안 1').click({ timeout: 30_000 })
    await button(page, '시안 1로 확정').click()
    await expect(page.locator('.ws-state')).toHaveText('확정함')
    await page.locator('button.ws-next').filter({ hasText: '다음 단계로' }).click()
    await expect(currentStage(page)).toContainText('픽셀')
    await button(page, '실행').click()

    // The pixel run fails: its reason and the ways on are said where the picture would be.
    const failed = page.locator('.tw-failed')
    await expect(page.locator('.ws-state')).toHaveText('결과 없음 · 마지막 실행 실패', { timeout: 60_000 })
    await expect(failed).toContainText('마지막 실행이 멈춘 까닭')
    await expect(failed).toContainText('변형 견본이 4×4칸 밖으로')
    await expect(failed.getByRole('button', { name: '시안 다시 요청' })).toBeVisible()
    await expect(failed).toContainText('재질 조합')
    await expect(page.locator('button.ws-next')).toHaveText('다른 시안 고르기')

    // 「시안 다시 요청」 opens the design with its request; the two materials drawn apart go through.
    await failed.getByRole('button', { name: '시안 다시 요청' }).click()
    const dialog = page.getByRole('dialog', { name: '작업 값·실행' })
    await expect(dialog).toBeVisible()
    await fake.setPlan({ designFiles: await writeDrawnMaterials(pictures, [['#5aa050', '#3c8c3c'], ['#3c64b4', '#2850a0']]) })
    await dialog.getByPlaceholder('무엇이 아쉬운지 적어 주세요').fill('변형 견본을 위 재질로만 칸에 맞춰 주세요')
    await dialog.getByRole('button', { name: 'Codex에 다시 요청' }).click()
    await dialog.getByRole('button', { name: '닫기' }).click()
    await button(page, '시안 2').click({ timeout: 30_000 })
    await button(page, '시안 2로 확정').click()
    await expect(page.locator('.ws-state')).toHaveText('확정함')
    await page.locator('button.ws-next').filter({ hasText: '다음 단계로' }).click()
    await expect(currentStage(page)).toContainText('픽셀')
    await expect(failed).toHaveCount(0)
    await button(page, '실행').click()
    await expect(page.locator('.ws-state')).toHaveText('결과 확인', { timeout: 60_000 })
    await button(page, '받기').click({ timeout: 30_000 })
    await expect(page.locator('.ws-state')).toHaveText('작업본')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W82 · 픽셀화 전후를 비교한 뒤 고른 색이 에셋에 들어감', async () => {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '팔레트 비교에 Python이 필요합니다')
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('팔레트 작업 화면')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const { root } = fixture.library
    const palette = await createPalette(fixture.library, '여울빛', ['#646293', '#d6b37a'])
    const { asset } = await createKindAsset({
      root, name: '파란 여울', request: '파란 물결과 밝은 모래', gameId: null,
      palette: { paletteId: palette.paletteId, version: palette.version },
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } }
    })
    const { nativeTiles: _nativeTiles, ...legacyMeta } = asset.meta
    await writeJsonAtomic(assetPaths.meta(asset.dir), legacyMeta)
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const picture = blankImage(32, 32)
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) {
      setPixel(picture, x, y, x % 8 < 4 ? '#2361dd' : '#d6b37a')
    }
    const [candidate] = await appendDesignCandidates(target, [{ bytes: encodePng(picture), runId: 'design', tool: 'codex' }])
    const picked = await pickCandidate(target, candidate.id)
    if (!picked.draft) throw new Error('재질 시안을 골라야 합니다.')
    await confirmStage(target, picked.draft.documentHash)
    const store = new StageStore<PixelDocument>(asset, '02-pixel')
    app = await workspace(fixture)
    const page = await app.firstWindow()
    const pixelRuns = () => page.evaluate(({ root, assetId }) => window.aixelRuns.assetRuns(root, assetId), target)
      .then((runs) => runs.filter(({ target }) => target.stageId === '02-pixel'))
    await page.setViewportSize({ width: 1360, height: 900 })
    const assetBytes = async () => {
      const files = await readdir(asset.dir, { recursive: true, withFileTypes: true })
      return Promise.all(files.filter((file) => file.isFile()).map(async (file) => {
        const path = join(file.parentPath, file.name)
        return [path, (await readFile(path)).toString('base64')]
      }))
    }
    const before = await assetBytes()
    await button(page, '파란 여울').click()
    await expect(currentStage(page)).toBeVisible()
    expect(await assetBytes()).toEqual(before)
    if (!(await currentStage(page).innerText()).includes('픽셀')) await openTask(page, /^픽셀/)
    await button(page, '실행').click()
    const review = page.getByRole('dialog', { name: '픽셀화 팔레트 확인' })
    await expect(review).toContainText(/#2361dd.*#646293/)
    await expect(review.getByRole('slider', { name: '적용 전후 비교 위치' })).toBeVisible()
    expect(await pixelRuns()).toHaveLength(0)
    expect(await store.hasDraft()).toBe(false)
    const after = review.getByRole('img', { name: /^기존 팔레트 적용/ })
    const original = await after.getAttribute('src')
    if (!original) throw new Error('팔레트 적용 그림을 읽지 못했습니다.')
    const color = review.getByRole('checkbox', { name: '#2361dd' })
    await color.click()
    await expect(color).toBeChecked()
    await expect(after).toHaveAttribute('src', original)
    await expect(button(page, '이 팔레트로 받기')).toHaveCount(0)
    await button(page, '색 더해 다시 맞추기').click()
    const adjusted = page.getByRole('dialog', { name: '색을 더한 팔레트 확인' })
    await expect(adjusted.getByRole('img', { name: '기존 팔레트 적용', exact: true })).toHaveAttribute('src', original)
    await expect(adjusted.getByRole('img', { name: /^색을 더한 팔레트 적용/ })).not.toHaveAttribute('src', original)
    await expect(adjusted).toContainText('확정한 에셋의 팔레트')
    expect(await pixelRuns()).toHaveLength(0)
    expect(await store.hasDraft()).toBe(false)
    const dir = process.env.AIXEL_E2E_SHOTS
    if (dir) await page.screenshot({ path: join(dir, 'w82tilepixel-selection.png') })
    await button(page, '후보 다시 고르기').click()
    await expect(color).toBeChecked()
    await button(page, '색 더해 다시 맞추기').click()
    await expect(adjusted.getByRole('img', { name: /^색을 더한 팔레트 적용/ })).toBeVisible()
    expect(await pixelRuns()).toHaveLength(0)
    await button(page, '이 팔레트로 받기').click()
    await expect(review).toHaveCount(0)
    await expect.poll(pixelRuns).toHaveLength(1)
    expect(await store.hasDraft()).toBe(false)
    await button(page, '받기').click()
    await expect.poll(async () => await store.hasDraft() ? (await store.readDraft()).document.palette : null)
      .toEqual(['#646293', '#d6b37a', '#2361dd'])
    expect((await readPalette(fixture.library, palette.paletteId)).colors).toEqual(palette.colors)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W180 · 새 재질을 게임 격자에 그려 마무리까지 확정', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('직접 그린 재질')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const { root } = fixture.library
    const pictures = dirname(root)
    const fake = await prepareFakeAi(pictures)
    const tile = blankImage(16, 16)
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
      setPixel(tile, x, y, x < 2 || x >= 14 || y < 2 || y >= 14 ? colors[2] : y < 6 ? colors[0] : colors[1])
    }
    const file = join(pictures, 'native-material.png')
    await writeFile(file, encodePng(tile))
    await fake.setPlan({ designFile: file })
    app = await workspace(fixture, fake.env)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1360, height: 900 })
    await openNewAsset(page)
    await button(page, '재질').click()
    await page.getByRole('textbox', { name: '요청 글', exact: true }).fill('회색 돌바닥')
    await page.getByRole('combobox', { name: '시안 수' }).selectOption('1')
    await button(page, 'AI와 모델 고르기').click()
    await page.locator('#new-tool').selectOption('codex')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: /^에셋 만들기/ }).click()
    await button(page, '시안 1').click({ timeout: 30_000 })
    await button(page, '시안 1로 확정').click()
    await expect(page.locator('.ws-state')).toHaveText('확정함')

    for (const step of ['픽셀', '정리', '손질', '마무리']) {
      await page.locator('button.ws-next').filter({ hasText: '다음 단계로' }).click()
      await expect(currentStage(page)).toContainText(step)
      if (step === '픽셀' || step === '마무리') await button(page, '실행').click()
      if (step !== '손질') await button(page, '받기').click({ timeout: 30_000 })
      await page.getByRole('button', { name: /^1판으로 확정/ }).click()
      await expect(page.getByRole('dialog', { name: '픽셀화 팔레트 확인' })).toHaveCount(0)
      await expect(page.locator('.ws-state')).toHaveText('확정함')
    }
    const [id] = await listAssetIds(fixture.library)
    const asset = await openAsset(fixture.library, id)
    expect(asset.meta.nativeTiles).toBe(true)
    const final = await new StageStore<PixelDocument>(asset, '05-material').latestVersion()
    expect(final?.document).toMatchObject({ width: 16, height: 16, finish: { kind: 'material' } })
    const image = await framePng(asset, final!.document)
    expect(decodePng(image).data).toEqual(tile.data)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

for (const camera of ['side', 'top-down'] as const) test(`W180 · ${camera} 타일셋을 AI 타일로 만들고 다른 게임으로 보내기`, async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('AI 타일셋')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const { root } = fixture.library
    for (const gameId of ['original', 'recipient']) {
      await writeJsonAtomic(join(libraryPaths.profiles(root), `${gameId}.json`), {
        schemaVersion: 1, gameId, name: gameId, version: 1, view: camera === 'side' ? 'side' : 'top',
        camera, tileSize: { width: 16, height: 16 }, palette: colors, style: null,
        referenceHeight: null, characters: [], items: []
      })
    }
    const { asset: material } = await createKindAsset({ root, name: '회색 견본', request: '회색 바닥', gameId: 'original',
      settings: { kind: 'material', material: { tileSize: 16, view: camera, repeat: 'both', variants: 1 } } })
    const files = dirname(root)
    const tilePackFiles: Record<string, string> = { 'layout.json': join(files, 'layout.json') }
    await writeJsonAtomic(tilePackFiles['layout.json'], { layout: 'continuous' })
    for (const [i, { id, rule }] of TILE_PACK_PARTS.entries()) {
      const tile = blankImage(16, 16)
      const detail = rule && 'cells' in rule
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        if (detail && (x < 2 || y < 2)) continue
        setPixel(tile, x, y, x < 2 || x > 13 || y < 2 || y > 13 ? colors[2] : y < 4 + i ? colors[0] : colors[1])
      }
      const bytes = encodePng(tile)
      const file = join(files, `${id}.png`)
      tilePackFiles[`${id}.png`] = file
      await writeFile(file, bytes)
      if (i !== 0) continue
      const stage = new StageStore<PixelDocument>(material, '05-material')
      await stage.createDraft({ ...pixelDocument(16, 16, colors, await material.blobs.put(bytes, 'png')),
        finish: { kind: 'material', route: 'drafts', swatch: null } }, 'human')
      await stage.commitVersion('human')
    }
    const fake = await prepareFakeAi(files)
    await fake.setPlan({ tilePackFiles })
    app = await workspace(fixture, fake.env)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1360, height: 900 })
    await openNewAsset(page)
    await page.locator('#new-profile').selectOption('original')
    await button(page, '타일셋').click()
    await openPart(page, 'lower')
    const lowerMode = page.getByRole('group', { name: '아래쪽 바탕' })
    const empty = lowerMode.getByRole('button', { name: '빈 곳', exact: true })
    await expect(empty).toHaveAttribute('aria-pressed', String(camera === 'side'))
    if (camera === 'top-down') await empty.click()
    await openPart(page, 'upper')
    await button(page, '회색 견본').click()
    await page.getByRole('button', { name: /^에셋 만들기/ }).click()

    const draw = button(page, '타일 한 벌 그리기')
    await expect(draw).toBeVisible()
    await page.getByRole('combobox', { name: '실행할 AI' }).selectOption('codex')
    await draw.click()
    const preview = page.getByRole('img', { name: '타일을 칠한 방 조각' })
    const error = page.getByRole('button', { name: /^오류 [1-9]/ })
    await expect(preview.or(error).first()).toBeVisible({ timeout: 30_000 })
    if (await error.isVisible()) {
      await error.click()
      await expect(page.getByRole('dialog')).toBeVisible()
      await page.getByRole('button', { name: /원문 펼치기/ }).click()
    }
    await expect(preview).toBeVisible()
    await button(page, '마무리에서 확인').click()
    await page.getByRole('button', { name: /^1판으로 확정/ }).click()
    const next = page.locator('.ws-next')
    await expect(next).toHaveText('게임에 보내기')
    await page.getByRole('combobox', { name: '받는 게임' }).selectOption('recipient')
    await next.click()
    await expect(page.getByRole('status').filter({ hasText: '보냈습니다.' })).toBeVisible()
    const assets = await Promise.all((await listAssetIds(fixture.library)).map(id => openAsset(fixture.library, id)))
    expect(assets.map(asset => asset.meta.kind).sort()).toEqual(['material', 'tileset'])
    const tileset = assets.find(asset => asset.meta.kind === 'tileset')!
    const exported = gameExportDir(root, tileset.meta.assetId, 'recipient')
    const sheet = decodePng(await readFile(join(exported, 'tiles.png')))
    expect([sheet.width, sheet.height]).toEqual([128, 32])
    await button(page, '라이브러리').first().click()
    await expect(button(page, tileset.meta.name)).toBeVisible()
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

for (const { label, layout, motion, lower } of [
  { label: 'grass-path-16', layout: 16, motion: false, lower: '흙길' },
  { label: 'grass-path-47', layout: 47, motion: false, lower: '흙길' },
  { label: 'flowing-water', layout: 47, motion: true, lower: '샘물' }
]) test(`W180 · 탑다운 두 재질 보내기 · ${label}`, async () => {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '타일 굽기에 Python이 필요합니다')
  test.setTimeout(120_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture(label)
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const { root } = fixture.library
    const ramps = {
      풀밭: ['#385330', '#4b6935', '#698741'],
      흙길: ['#734e39', '#9b7150', '#bb905f'],
      샘물: ['#294e68', '#3c7688', '#73a6a8']
    }
    const palette = Object.values(ramps).flat()
    for (const gameId of ['original', 'recipient']) {
      await writeJsonAtomic(join(libraryPaths.profiles(root), `${gameId}.json`), {
        schemaVersion: 1, gameId, name: gameId, version: 1, view: 'top', camera: 'top-down',
        tileSize: { width: 16, height: 16 }, palette, style: null, referenceHeight: null, characters: [], items: []
      })
    }
    for (const [name, ramp] of Object.entries(ramps)) {
      const { asset } = await createKindAsset({ root, name, request: name, gameId: 'original',
        settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
      expect(asset.meta.nativeTiles).toBe(true)
      const image = blankImage(16, 16)
      for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
        const ink = name === '샘물'
          ? ((x + 3 * y) % 17 < 4 && x > 1 && x < 14 ? 2 : y % 4 === 0 ? 0 : 1)
          : ((x * 19 + y * 13 + x * y) % 31 < 5 ? 0 : (x * 11 + y * 23) % 37 < 4 ? 2 : 1)
        setPixel(image, x, y, ramp[ink])
      }
      const stage = new StageStore<PixelDocument>(asset, '05-material')
      await stage.createDraft({ ...pixelDocument(16, 16, palette, await asset.blobs.put(encodePng(image), 'png')),
        finish: { kind: 'material', route: 'drafts', swatch: null } }, 'human')
      await stage.commitVersion('human')
    }
    const fake = await prepareFakeAi(dirname(root))
    await fake.setPlan({ nativeBoundary: layout === 16 })
    app = await workspace(fixture, fake.env)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    await openNewAsset(page)
    await page.locator('#new-profile').selectOption('original')
    await button(page, '타일셋').click()
    await openPart(page, 'upper')
    await button(page, '풀밭').click()
    await openPart(page, 'lower')
    await expect(page.getByRole('group', { name: '아래쪽 바탕' }).getByRole('button', { name: '재질', exact: true }))
      .toHaveAttribute('aria-pressed', 'true')
    await button(page, lower).click()
    if (layout === 47) await pickIn(page, 'layout', '47장 · 여덟 이웃')
    if (motion) await button(page, '흐르는 물').click()
    await page.locator('#new-name').fill(label)
    await page.getByRole('button', { name: /^에셋 만들기/ }).click()
    if (layout === 16) {
      await openStage(page, '경계 모양')
      await button(page, '16조각 요청으로').click()
      await page.locator('button.ws-next').click()
      const phase = page.locator('.ws-state')
      await expect(phase).toHaveText(/결과 · 받기 전|실패|검사 못 함|막힘/, { timeout: 30_000 })
      const failure = page.locator('.ep-pop').first()
      expect(await failure.isVisible() ? await failure.innerText() : await phase.innerText()).toBe('결과 · 받기 전')
      await page.locator('button.ws-next').click()
      await expect(currentStage(page)).toContainText('손질', { timeout: 40_000 })
    } else {
      await expect(page.getByLabel('합성 견본 방')).toBeVisible()
      await page.getByRole('button', { name: /^시안 1로 확정/ }).click()
    }
    const steps = layout === 16 ? ['손질', '마무리'] : ['픽셀', '정리', '손질', '마무리']
    for (const step of steps) {
      if (!(layout === 16 && step === '손질')) await button(page, '다음 단계로').click()
      await expect(currentStage(page)).toContainText(step)
      if (step === '픽셀' || step === '마무리') await button(page, '실행').click()
      if (step !== '손질') await button(page, '받기').click({ timeout: 30_000 })
      await page.getByRole('button', { name: /^1판으로 확정/ }).click()
      await expect(page.locator('.ws-state')).toHaveText('확정함')
    }
    if (motion) {
      await button(page, '다음 단계로').click()
      await expect(currentStage(page)).toContainText('움직임')
      await button(page, '실행').click()
      await button(page, '받기').click({ timeout: 30_000 })
      await page.getByRole('button', { name: /^1판으로 확정/ }).click()
    }
    const next = page.locator('button.ws-next')
    await expect(next).toHaveText('게임에 보내기')
    const room = page.getByLabel(motion ? '움직이는 견본 방' : '타일셋 견본 방')
    await expect(room).toBeVisible()
    const shots = process.env.AIXEL_E2E_SHOTS
    if (shots) {
      await mkdir(shots, { recursive: true })
      await page.screenshot({ path: join(shots, `w180-${label}.png`) })
    }

    await page.getByRole('combobox', { name: '받는 게임' }).selectOption('recipient')
    await next.click()
    await expect(page.getByRole('status').filter({ hasText: '보냈습니다.' })).toBeVisible()
    const assets = await Promise.all((await listAssetIds(fixture.library)).map(id => openAsset(fixture.library, id)))
    const made = assets.find(({ meta }) => meta.kind === 'tileset')!
    expect(made.meta.nativeTiles).toBe(true)
    const folder = gameExportDir(root, made.meta.assetId, 'recipient')
    const sheet = decodePng(await readFile(join(folder, 'tiles.png')))
    expect([sheet.width, sheet.height]).toEqual([128, layout === 16 ? 32 : 96])
    const tileset = JSON.parse(await readFile(join(folder, 'tileset.json'), 'utf8'))
    expect(tileset).toMatchObject({ layout, tileWidth: 16, tileHeight: 16 })
    expect(tileset.tiles).toHaveLength(layout)
    if (motion) {
      const cuts = decodePng(await readFile(join(folder, 'motion', 'tiles.png')))
      expect(tileset.motion).toMatchObject({ cuts: 8, side: 'lower' })
      expect(tileset.motion.durations).toHaveLength(8)
      expect([cuts.width, cuts.height]).toEqual([sheet.width, sheet.height * 8])
      const cutBytes = sheet.width * sheet.height * 4
      expect(Buffer.from(cuts.data.subarray(0, cutBytes))
        .equals(cuts.data.subarray(cutBytes, cutBytes * 2))).toBe(false)
    }
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

for (const { layout, motion } of [{ layout: 16, motion: false }, { layout: 47, motion: true }] as const) {
  test(`W180 · 쿼터뷰 두 재질 ${layout}장${motion ? '과 물' : ''}을 다른 게임에 보내기`, async () => {
    test.skip(!process.env.AIXEL_TEST_PYTHON, '타일과 움직임 굽기에 Python이 필요합니다')
    registerBuiltinMethods()
    const fixture = await prepareTaskFixture('쿼터뷰 AI 타일셋')
    let app: Awaited<ReturnType<typeof workspace>> | undefined
    try {
      const { root } = fixture.library
      const upper = ['#385330', '#4b6935', '#698741']
      const lower = motion ? ['#294e68', '#3c7688', '#73a6a8'] : ['#734e39', '#9b7150', '#bb905f']
      const palette = [...upper, ...lower]
      const lowerName = motion ? '샘물' : '흙길'
      for (const gameId of ['original', 'recipient']) {
        await writeJsonAtomic(join(libraryPaths.profiles(root), `${gameId}.json`), {
          schemaVersion: 1, gameId, name: gameId, version: 1, view: 'top', camera: 'quarter',
          tileSize: { width: 32, height: 16 }, palette, style: null,
          referenceHeight: null, characters: [], items: []
        })
      }
      for (const [name, ramp] of [['풀밭', upper], [lowerName, lower]] as const) {
        const { asset } = await createKindAsset({ root, name, request: name, gameId: 'original',
          settings: { kind: 'material', material: { tileSize: 32, view: 'quarter', repeat: 'both', variants: 1 } } })
        const image = blankImage(32, 32)
        for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) setPixel(image, x, y, ramp[(x + y) % 3])
        const stage = new StageStore<PixelDocument>(asset, '05-material')
        await stage.createDraft({ ...pixelDocument(32, 32, palette, await asset.blobs.put(encodePng(image), 'png')),
          finish: { kind: 'material', route: 'drafts', swatch: null } }, 'human')
        await stage.commitVersion('human')
      }
      const settings: TilesetSettings = { view: 'quarter', tileSize: 32, layout,
        upper: { source: 'words', description: '풀밭' }, lower: { source: 'words', description: lowerName } }
      const tilePackFiles: Record<string, string> = {}
      for (const id of quarterParts(settings)) {
        const tile = blankImage(32, 16)
        for (const [i, kind] of tileClasses(settings, quarterMask(settings, id)).entries()) {
          if (!kind) continue
          const x = i % 32, y = Math.floor(i / 32)
          const variant = Number(id.match(/^(?:base|lower)-([1-4])$/)?.[1] ?? 1)
          const ink = ((x - (12 + variant * 2)) ** 2 + (y - 8) ** 2 < 12) ? (y % 3) : 1
          setPixel(tile, x, y, (kind === 1 ? upper : lower)[ink])
        }
        const file = join(dirname(root), `${id}.png`)
        await writeFile(file, encodePng(tile))
        tilePackFiles[`${id}.png`] = file
      }
      const fake = await prepareFakeAi(dirname(root))
      await fake.setPlan({ tilePackFiles })
      app = await workspace(fixture, fake.env)
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await openNewAsset(page)
      await page.locator('#new-profile').selectOption('original')
      await button(page, '타일셋').click()
      await openPart(page, 'upper')
      await button(page, '풀밭').click()
      await openPart(page, 'lower')
      await button(page, lowerName).click()
      if (layout === 47) await pickIn(page, 'layout', '47장 · 여덟 이웃')
      if (motion) await button(page, '흐르는 물').click()
      await page.locator('#new-name').fill(`마름모 ${layout}장`)
      await page.getByRole('button', { name: /^에셋 만들기/ }).click()
      await page.getByRole('combobox', { name: '실행할 AI' }).selectOption('codex')
      await button(page, '타일 한 벌 그리기').click()
      await expect(page.getByRole('img', { name: '타일을 칠한 방 조각' })).toBeVisible({ timeout: 30_000 })
      await button(page, '마무리에서 확인').click()
      await page.getByRole('button', { name: /^1판으로 확정/ }).click()
      if (motion) {
        await button(page, '다음 단계로').click()
        await expect(currentStage(page)).toContainText('움직임')
        await button(page, '실행').click()
        await button(page, '받기').click({ timeout: 30_000 })
        await page.getByRole('button', { name: /^1판으로 확정/ }).click()
      }
      const next = page.locator('button.ws-next')
      await expect(next).toHaveText('게임에 보내기')
      await page.getByRole('combobox', { name: '받는 게임' }).selectOption('recipient')
      await next.click()
      await expect(page.getByRole('status').filter({ hasText: '보냈습니다.' })).toBeVisible()
      const assets = await Promise.all((await listAssetIds(fixture.library)).map(id => openAsset(fixture.library, id)))
      const made = assets.find(asset => asset.meta.kind === 'tileset')!
      expect(made.meta.nativeTiles).toBe(true)
      const folder = gameExportDir(root, made.meta.assetId, 'recipient')
      const sent = JSON.parse(await readFile(join(folder, 'tileset.json'), 'utf8'))
      expect(sent).toMatchObject({ layout, tileWidth: 32, tileHeight: 16 })
      expect(sent.tiles).toHaveLength(layout)
      expect(decodePng(await readFile(join(folder, 'lower.png')))).toMatchObject({ width: 32, height: 16 })
      await expect(readFile(join(gameExportDir(root, made.meta.assetId, 'original'), 'tileset.json'))).rejects.toMatchObject({ code: 'ENOENT' })
      if (motion) {
        const cuts = decodePng(await readFile(join(folder, 'motion', 'tiles.png')))
        expect(sent.motion).toMatchObject({ cuts: 8, side: 'lower' })
        const cutBytes = cuts.width * cuts.height * 4 / 8
        expect(Buffer.from(cuts.data.subarray(0, cutBytes)).equals(cuts.data.subarray(cutBytes, cutBytes * 2))).toBe(false)
      }
    } finally {
      await app?.close()
      await fixture.dispose()
    }
  })
}

// The source is independent of the production reference drawing. Each role carries a
// different off-center pixel so swapped pieces and incorrect mirroring are visible.
function w93WallPicture(wall: FrontWallSettings) {
  const { width, height, boxes } = wallSlots(wall)
  const scale = 3
  const image = blankImage(width * scale, height * scale)
  const rise = (wall.frontHeight - 1) * 16
  const pieceHeight = 16 + rise
  for (const [i, [left, top]] of boxes.entries()) {
    const raised = i === 0 || i === 3 || i === 5
    const start = raised ? 0 : rise
    for (let y = start; y < pieceHeight; y++) for (let x = 0; x < 16; x++) {
      const color = x === i + 1 && y === rise + 8 ? colors[1] : !raised || y < 5 ? colors[0] : colors[2]
      for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
        setPixel(image, (left + x) * scale + dx, (top + y) * scale + dy, color)
      }
    }
  }
  return encodePng(image)
}

test('W93 · 위에서 본 벽의 두 높이를 확정하고 문틀과 게임 시점을 확인', async () => {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '벽 검사에 Python이 필요합니다')
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('위에서 본 벽 세트')
  let app: Awaited<ReturnType<typeof workspace>> | undefined
  try {
    const { root } = fixture.library
    for (const [gameId, name, camera, size] of [
      ['top-game', '위에서 본 게임', 'top-down', 16],
      ['quarter-game', '쿼터뷰 게임', 'quarter', 32],
      ['side-game', '옆에서 본 게임', 'side', 32]
    ] as const) {
      await writeJsonAtomic(join(libraryPaths.profiles(root), `${gameId}.json`), {
        schemaVersion: 1, gameId, name, version: 1, view: camera === 'side' ? 'side' : 'top',
        camera, tileSize: { width: size, height: size }, palette: colors, style: null,
        referenceHeight: null, characters: [], items: []
      })
    }
    const pictures = await Promise.all(([1, 2] as const).map(async (frontHeight) => {
      const wall = { view: 'top-down', tileSize: 16, frontHeight, capHeight: 5, actor: null } as const
      const name = `회색 벽 ${frontHeight}칸`
      const { asset } = await createKindAsset({ root, name, request: '회색 돌벽', gameId: 'top-game', settings: { kind: 'wall', wall } })
      const designFile = join(dirname(fixture.userData), `wall-${frontHeight}.png`)
      await writeFile(designFile, w93WallPicture(wall))
      return { asset, wall, name, designFile }
    }))
    const fake = await prepareFakeAi(dirname(fixture.userData))
    app = await workspace(fixture, fake.env)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 960 })
    const shots = process.env.AIXEL_E2E_SHOTS
    if (shots) await mkdir(shots, { recursive: true })
    const shot = async (name: string) => {
      if (shots) await page.screenshot({ path: join(shots, `${name}.png`) })
    }
    await openNewAsset(page)
    const profile = page.locator('#new-profile')
    await profile.selectOption('top-game')
    await button(page, '벽 세트').click()
    await openPart(page, 'view')
    await expect(inPanel(page, '탑다운 · 게임')).toHaveAttribute('aria-pressed', 'true')
    // W95: a new top-down wall is 「상자 안」; the W93 shape is the other choice.
    await pickIn(page, 'wall', '앞면만')
    await expect(inPanel(page, '1칸')).toHaveAttribute('aria-pressed', 'true')
    await inPanel(page, '2칸').click()
    const capHeight = page.getByLabel('윗면 높이 (px)')
    await expect(capHeight).toHaveAttribute('placeholder', '6')
    await capHeight.fill('5')
    await shot('wall-form-top')
    await openPart(page, 'tile')
    const sizes = page.locator('.new-stage-panel')
    await sizes.getByRole('button', { name: '24px', exact: true }).click()
    await profile.selectOption('side-game')
    // W112: 옆모습 규격이 없으므로 이 에셋의 시점부터 고릅니다.
    await expect(page.locator('#new-asset-why')).toHaveText('벽 세트에는 옆모습이 없습니다.')
    await expect(page.getByRole('group', { name: '시점 고르기' }).getByRole('button')).toHaveText(['쿼터뷰', '탑다운'])
    await shot('wall-form-side')
    await profile.selectOption('quarter-game')
    await openPart(page, 'view')
    await expect(inPanel(page, '쿼터뷰 · 게임')).toHaveAttribute('aria-pressed', 'true')
    await openPart(page, 'tile')
    await expect(sizes.getByRole('button', { name: /게임 기본 32px/ })).toHaveAttribute('aria-pressed', 'true')
    await shot('wall-form-quarter')
    await profile.selectOption('top-game')
    await button(page, '소품').click()
    await pickIn(page, 'view', '옆모습')
    await openPart(page, 'prop')
    await page.getByLabel('한 칸 px').fill('24')
    await profile.selectOption('quarter-game')
    await expect(page.getByLabel('한 칸 px')).toHaveValue('')
    await expect(page.getByLabel('한 칸 px')).toHaveAttribute('placeholder', '32')
    await openPart(page, 'view')
    await expect(inPanel(page, '쿼터뷰 · 게임')).toHaveAttribute('aria-pressed', 'true')
    await profile.selectOption('top-game')
    await openPart(page, 'exit')
    await page.getByRole('checkbox', { name: /방 출구 문틀/ }).check()
    await openPart(page, 'prop')
    const doorHeight = page.getByLabel('앞면 높이 (칸)')
    await expect(doorHeight.locator('option:checked')).toHaveText('1')
    await expect(page.getByText('캔버스 16×16px', { exact: true })).toBeVisible()
    await doorHeight.selectOption({ label: '2' })
    await expect(page.getByText('캔버스 16×32px', { exact: true })).toBeVisible()
    await doorHeight.selectOption({ label: '1' })
    await openPart(page, 'exit')
    await page.getByLabel('문틀 방향').selectOption('up')
    await page.getByLabel('문틀 상태').selectOption('locked')
    await page.getByLabel('문틀 벌 이름').fill('stone_door')
    await shot('door-form')
    await button(page, '라이브러리').click()

    for (const { asset, wall, name, designFile } of pictures) {
      await fake.setPlan({ designFile })
      await button(page, name).click()
      await button(page, '시안 받기').click()
      await button(page, '시안 1').click()
      await shot(`h${wall.frontHeight}-01-design`)
      await button(page, '시안 1로 확정').click()
      for (const [index, step] of ['픽셀', '정리', '손질', '마무리'].entries()) {
        await expect(page.locator('.ws-state')).toHaveText('확정함')
        await page.locator('button.ws-next').filter({ hasText: '다음 단계로' }).click()
        await expect(currentStage(page)).toContainText(step)
        if (step === '픽셀' || step === '마무리') await button(page, '실행').click()
        if (step !== '손질') await button(page, '받기').click({ timeout: 30_000 })
        const confirm = page.getByRole('button', { name: /^1판으로 확정/ })
        await expect(confirm).toBeEnabled()
        if (step === '마무리') await button(page, '조각 시트').click()
        await shot(`h${wall.frontHeight}-0${index + 2}-stage`)
        if (step === '마무리') {
          await button(page, '견본 방').click()
          const room = page.getByAltText('견본 방 · 사각 방과 꺾인 방')
          await expect.poll(() => room.evaluate((image: HTMLImageElement) => image.naturalHeight)).toBe((7 + wall.frontHeight) * wall.tileSize)
          const roomMarkers = await room.evaluate((image: HTMLImageElement, rise) => {
            const canvas = document.createElement('canvas')
            canvas.width = image.naturalWidth
            canvas.height = image.naturalHeight
            const ctx = canvas.getContext('2d')!
            ctx.drawImage(image, 0, 0)
            return [[20, 24 + rise], [155, 24 + rise], [21, 104 + rise], [154, 104 + rise],
              [217, 56 + rise], [278, 56 + rise], [231, 88 + rise], [264, 88 + rise]].map(([x, y]) => [...ctx.getImageData(x, y, 1, 1).data])
          }, (wall.frontHeight - 1) * 16)
          expect(roomMarkers).toEqual(Array.from({ length: 8 }, () => [128, 128, 128, 255]))
          await shot(`h${wall.frontHeight}-room`)
        }
        await confirm.click()
      }
      await expect(page.locator('.ws-state')).toHaveText('확정함')
      const version = await new StageStore<PixelDocument>(asset, '05-wall').latestVersion()
      if (version?.document.finish?.kind !== 'wall') throw new Error('벽 마무리를 확정해야 합니다.')
      expect(version.document.finish.pieces).not.toHaveProperty('low')
      const { files } = await exportTileFiles(asset, version, { kind: 'wall', wall }, version.document.finish, {
        resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON, workRoot: dirname(fixture.userData)
      })
      expect(files.map(({ path }) => path)).toEqual(['walls.png', 'wall.json'])
      const strip = decodePng(files[0].bytes)
      expect([strip.width, strip.height]).toEqual([112, 16 * wall.frontHeight])
      const markerY = (wall.frontHeight - 1) * 16 + 8
      for (let column = 0; column < 7; column++) {
        expect(pixelAt(strip, column * 16 + column + 1, markerY)).toBe(colors[1])
        expect(pixelAt(strip, column * 16 + 14 - column, markerY)).not.toBe(colors[1])
      }
      const value = JSON.parse(Buffer.from(files[1].bytes).toString('utf8'))
      expect(value).toEqual({
        version: 2, view: 'top-down', tileSize: 16, frontHeight: wall.frontHeight,
        file: 'walls.png', columns: 7, fallback: 0,
        pieces: [
          ['top', 0, false], ['bottom', 1, false], ['left', 2, false], ['right', 2, true],
          ['outer-top-left', 3, false], ['outer-top-right', 3, true],
          ['outer-bottom-left', 4, false], ['outer-bottom-right', 4, true],
          ['inner-top-left', 5, false], ['inner-top-right', 5, true],
          ['inner-bottom-left', 6, false], ['inner-bottom-right', 6, true]
        ].map(([role, column, flipX], index) => ({ index, role, atlas: [column, 0], flipX }))
      })
      await button(page, '라이브러리').click()
    }
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
