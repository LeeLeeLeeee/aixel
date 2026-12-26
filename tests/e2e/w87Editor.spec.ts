import { _electron as electron, expect, test, type Locator, type Page } from '@playwright/test'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createAsset, openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { EDITOR_IPC } from '../../src/shared/api'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import { addReferenceLayer } from '../../src/core/methods/pixel/docChanges'
import { duplicateFrame } from '../../src/core/methods/pixel/frameChanges'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore, documentHash } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { readStageArtifacts } from '../../src/core/stages/state'
import { LAYER_PAINT_LAYER, parseLayerPaintStage } from '../../src/shared/layered/paint'
import type { LayeredDoc } from '../../src/shared/layered/types'
import type { Proposal, StageCheck } from '../../src/shared/stages'
import { pauseIpc, prepareTaskFixture, writeTestSettings } from './taskFixture'
import { tallCopy } from './w81AssetFixture'
import { openStage } from './w82Tabs'
import { pictureTools } from './w74Tasks'
import { requirePrereqs } from './prereqs'

requirePrereqs('python', 'onboarding')

const rock = '#6b625a'
const spray = '#e8f0f8'

async function shot(page: Page, name: string): Promise<void> {
  const folder = process.env.AIXEL_E2E_SHOTS
  if (folder) await page.screenshot({ path: join(folder, name + '.png') })
}

async function clickPixel(page: Page | Locator, x: number, y: number): Promise<void> {
  const zoom = Number((await page.locator('.ws-info').innerText()).match(/(\d+)배/)?.[1])
  await page.locator('.ed-hit').click({ position: { x: (x + 0.5) * zoom, y: (y + 0.5) * zoom } })
}

async function viewCommand(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: '보기', exact: true }).click()
  await page.getByRole('menu', { name: '보기', exact: true }).getByText(name, { exact: true }).click()
}

test('W87 소품 레이어 그림에서 그린 픽셀 넣기, 버리기, 되돌리기', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('레이어 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { asset } = await createKindAsset({
      root: fixture.library.root, name: '바위 폭포', request: '바위 틈 폭포', gameId: null, layered: { template: 'waterfall' },
      settings: { kind: 'prop', prop: { footprint: { cols: 2, rows: 3 }, tileSize: 32, heightAllowance: 2, view: 'quarter', light: null, exitFrame: false } }
    })
    const image = blankImage(80, 104)
    for (let y = 20; y < 96; y++) for (let x = 14; x < 66; x++) setPixel(image, x, y, rock)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(80, 104, [rock, spray], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const parent = new StageStore<PixelDocument & { layered: LayeredDoc }>(asset, '04-layers')
    const drawings = async () => (await readdir(join(asset.dir, 'stages'))).filter(id => parseLayerPaintStage(id)?.layerId === 'spray')
    const scratchPixel = async () => {
      const [id] = await drawings()
      const { document } = await new StageStore<PixelDocument>(asset, id).readDraft()
      const paint = document.layers.find(({ id }) => id === LAYER_PAINT_LAYER)!
      const grid = await layerGrid(document, { blobs: asset.blobs }, paint, document.frames[0].id)
      return grid.cells[2 * document.width + 2]
    }
    const saved = async () => (await parent.readDraft()).document.layered.layers.find(({ id }) => id === 'spray')?.body

    await writeTestSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 860 })
    await page.getByRole('button', { name: '바위 폭포', exact: true }).click()
    const parentEditor = page.getByTestId('layer-editor')
    await expect(parentEditor).toBeVisible()
    const apply = page.getByRole('button', { name: '레이어에 넣기', exact: true })
    const editor = page.locator('.ws').filter({ has: apply }).last()
    const open = async () => {
      await page.getByTestId('layer-row-spray').locator('.layer-pick').click()
      await parentEditor.getByRole('button', { name: '직접 그리기', exact: true }).click()
      await expect(apply).toBeVisible()
    }
    await open()
    const timeline = editor.locator('.ws-timeline')
    const underlay = timeline.getByRole('row', { name: /밑바탕/ })
    await expect(timeline.locator('.ws-row')).toHaveCount(2)
    await expect(underlay.getByRole('button', { name: /숨기기|보이기/ })).toHaveCount(0)
    const opacity = editor.getByRole('slider', { name: '보기 투명도' })
    await expect(opacity).toBeDisabled()
    await editor.getByRole('button', { name: '위 그림 옅게', exact: true }).click()
    await opacity.fill('35')
    await expect(opacity).toHaveValue('35')
    await editor.getByRole('button', { name: '바위 폭포', exact: true }).click()
    const returns = editor.getByRole('dialog', { name: '레이어 그림 편집을 끝낼까요?' })
    await returns.getByRole('button', { name: '계속 그리기' }).click()
    await expect(returns).toHaveCount(0)

    await editor.getByRole('button', { name: spray, exact: true }).click()
    await clickPixel(editor, 2, 2)
    const library = editor.getByRole('button', { name: '라이브러리', exact: true })
    await library.click()
    await returns.getByRole('button', { name: '계속 그리기' }).click()
    await expect.poll(scratchPixel).toBe(spray)
    await library.click()
    await returns.getByRole('button', { name: '버리기', exact: true }).click()
    await expect(editor).toHaveCount(0)
    const assetRow = page.getByRole('button', { name: '바위 폭포', exact: true })
    await expect(assetRow).toBeVisible()
    await expect.poll(saved).toMatchObject({ cuts: [] })
    expect(await drawings()).toEqual([])

    await assetRow.click()
    await open()
    await editor.getByRole('button', { name: spray, exact: true }).click()
    await clickPixel(editor, 2, 2)
    await expect(editor.getByRole('button', { name: /^되돌리기/ })).toBeEnabled()
    await editor.getByRole('button', { name: /^되돌리기/ }).click()
    await expect.poll(scratchPixel).toBeNull()
    await editor.getByRole('button', { name: /^다시 하기/ }).click()
    await expect.poll(scratchPixel).toBe(spray)
    await editor.getByRole('button', { name: '위 그림 옅게', exact: true }).click()
    await shot(page, 'EditorPropLayer')

    await timeline.getByRole('button', { name: '레이어 더하기', exact: true }).click()
    const newLayer = timeline.getByRole('button', { name: '새 레이어', exact: true })
    await newLayer.click()
    await expect(newLayer).toHaveAttribute('aria-pressed', 'true')
    await clickPixel(editor, 3, 2)
    await timeline.getByRole('button', { name: '새 레이어 · 보임', exact: true }).click()
    await timeline.getByRole('button', { name: '새 레이어 · 숨김', exact: true }).click()
    await expect(timeline.locator('.ws-row')).toHaveCount(3)

    const painting = await pauseIpc(app, EDITOR_IPC.applyLayerPaint, { before: true })
    await library.click()
    const put = returns.getByRole('button', { name: '넣기', exact: true })
    await put.click()
    try {
      await painting.wait()
      await expect(library).toBeDisabled()
      await expect(apply).toBeDisabled()
      await expect(returns.getByRole('button', { name: '버리기', exact: true })).toBeDisabled()
      await page.keyboard.press('Escape')
      await expect(returns).toBeVisible()
    } finally {
      await painting.resume()
    }
    await expect(editor).toHaveCount(0)
    await expect(assetRow).toBeVisible()
    expect(await drawings()).toEqual([])
    const inserted = await saved()
    if (inserted?.kind !== 'frames' || inserted.cuts.length !== 1) throw new Error('물보라 한 컷이 필요합니다.')
    const insertedImage = decodePng(await asset.blobs.get(inserted.cuts[0].image))
    expect(pixelAt(insertedImage, 2, 2)).toBe(spray)
    expect(pixelAt(insertedImage, 3, 2)).toBe(spray)
    expect(pixelAt(insertedImage, 20, 25)).toBeNull()

    await assetRow.click()
    await parentEditor.getByRole('button', { name: /^되돌리기 · / }).click()
    await expect.poll(saved).toMatchObject({ cuts: [] })
    await viewCommand(page, '단계 화면')
    const stageTitle = page.locator('.stage-title h1')
    await expect(stageTitle).toBeVisible()
    await open()
    await editor.getByRole('button', { name: '넣지 않고 돌아가기', exact: true }).click()
    await expect(stageTitle).toBeVisible()
    await open()
    await editor.getByRole('button', { name: spray, exact: true }).click()
    await clickPixel(editor, 2, 2)
    await apply.click()
    await expect(stageTitle).toBeVisible()
    const stageInsert = await saved()
    if (stageInsert?.kind !== 'frames' || stageInsert.cuts.length !== 1) throw new Error('물보라 한 컷이 필요합니다.')
    expect(pixelAt(decodePng(await asset.blobs.get(stageInsert.cuts[0].image)), 2, 2)).toBe(spray)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W87 관절 고르기, 모형 겹치기, 움직이기와 되돌리기', async () => {
  const { fixture, assetId, open } = await tallCopy('관절 시험')
  try {
    const asset = await openAsset(fixture.library, assetId)
    const joints = new StageStore<PixelDocument>(asset, '05-joints')
    const hash = async () => documentHash((await joints.readDraft()).document)
    await open(async (page) => {
      await page.setViewportSize({ width: 1440, height: 860 })
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^관절/)
      await viewCommand(page, '화면에 맞추기')
      const list = page.locator('.ed-joint-list summary')
      const hip = page.getByRole('group', { name: '관절', exact: true }).getByRole('button', { name: '오른 고관절', exact: true })
      await list.click()
      await hip.click()
      await expect(hip).toBeHidden()
      await list.click()
      await expect(hip).toHaveAttribute('aria-pressed', 'true')
      await list.click()
      const model = page.getByRole('toolbar', { name: '그림 도구' }).getByRole('button', { name: '모형', exact: true })
      await model.click()
      await expect(page.locator('.ed-ws-model')).toBeVisible()
      await shot(page, 'EditorPoseJoint')
      await model.click()
      await expect(page.locator('.ed-ws-model')).toHaveCount(0)

      const original = await hash()
      const point = (await page.locator('.ed-point').first().boundingBox())!
      await page.mouse.move(point.x + point.width / 2, point.y + point.height / 2)
      await page.mouse.down()
      await page.mouse.move(point.x + point.width / 2 + 20, point.y + point.height / 2, { steps: 3 })
      await page.mouse.up()
      await expect.poll(hash).not.toBe(original)
      await page.locator('.ws').getByRole('button', { name: /^되돌리기/ }).click()
      await expect.poll(hash).toBe(original)
      const views = page.getByRole('group', { name: '관절과 부위' })
      await views.getByRole('button', { name: '부위', exact: true }).click()
      await expect(page.locator('.wa-picks')).toBeVisible()
      await views.getByRole('button', { name: '관절', exact: true }).click()
      await expect(list).toBeVisible()
    })
  } finally {
    await fixture.dispose()
  }
})

test('W87 크기가 다른 그림을 1배로 견주기, 비교 중 편집 잠금과 1배 미리 보기', async () => {
  const { fixture, assetId, open } = await tallCopy('비교 시험')
  try {
    const { asset: reference } = await createKindAsset({
      root: fixture.library.root, name: '작은 폭포', request: '크기 비교', gameId: null,
      settings: { kind: 'prop', prop: { footprint: { cols: 1, rows: 1 }, tileSize: 32, heightAllowance: 0, view: 'quarter', light: null, exitFrame: false } }
    })
    const image = blankImage(48, 32)
    for (let y = 10; y < 25; y++) for (let x = 13; x < 34; x++) setPixel(image, x, y, spray)
    const refStage = new StageStore<PixelDocument>(reference, '04-touch')
    await refStage.createDraft(pixelDocument(48, 32, [spray], await reference.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null })
    await refStage.commitVersion('human')
    const asset = await openAsset(fixture.library, assetId)
    const joints = new StageStore<PixelDocument>(asset, '05-joints')
    await open(async (page) => {
      await page.getByRole('button', { name: '톨', exact: true }).first().click()
      await openStage(page, /^관절/)
      const original = documentHash((await joints.readDraft()).document)
      const tools = pictureTools(page)
      const choose = tools.getByRole('button', { name: /^견줄 그림 ·/ })
      await choose.click()
      await tools.getByRole('button', { name: '작은 폭포 · 48 × 32', exact: true }).click()
      await choose.click()
      const opacity = tools.getByRole('slider', { name: '투명도', exact: true })
      await expect(opacity).toBeDisabled()
      await tools.getByRole('button', { name: '겹쳐 보기', exact: true }).click()
      await expect(choose).toHaveAttribute('aria-expanded', 'true')
      await opacity.fill('31')
      await expect(opacity).toHaveValue('31')
      const comparison = page.locator('.ed-ws-comparison')
      const pictures = comparison.locator('img.px')
      await expect(pictures).toHaveCount(2)
      await expect.poll(() => pictures.evaluateAll(([base, other]) =>
        Math.abs(base.getBoundingClientRect().bottom - other.getBoundingClientRect().bottom))).toBeLessThan(1)
      await tools.getByRole('button', { name: '나란히', exact: true }).click()
      await expect(opacity).toBeDisabled()
      await page.keyboard.press('Escape')
      await expect.poll(() => pictures.evaluateAll(nodes => nodes.map((node) => [node.clientWidth, node.clientHeight])))
        .toEqual([[64, 64], [48, 32]])
      await comparison.evaluate((node) => { node.style.width = '72px' })
      const panes = comparison.getByRole('region')
      await expect.poll(() => panes.evaluateAll(nodes => nodes.map((node) => node.scrollWidth > node.clientWidth)))
        .toEqual([true, true])
      await panes.first().evaluate((node) => { node.scrollLeft = 12 })
      await expect.poll(() => panes.evaluateAll(nodes => nodes.map((node) => node.scrollLeft))).toEqual([12, 0])
      await panes.last().evaluate((node) => { node.scrollLeft = 8 })
      await expect.poll(() => panes.evaluateAll(nodes => nodes.map((node) => node.scrollLeft))).toEqual([12, 8])
      await comparison.evaluate((node) => node.style.removeProperty('width'))
      await page.keyboard.press('b')
      await page.keyboard.press('Backspace')
      await pictures.first().click()
      await expect(page.locator('.ed-hit')).toHaveCount(0)
      expect(documentHash((await joints.readDraft()).document)).toBe(original)
      await tools.getByRole('button', { name: '더 보기' }).click()
      await tools.getByRole('combobox', { name: '미리 보기' }).selectOption('game')
      const preview = page.getByRole('complementary', { name: '게임 크기', exact: true })
      await expect(preview.locator('figure')).toHaveCount(2)
      await preview.getByRole('button', { name: '미리 보기 접기' }).click()
      await expect(preview.locator('figure')).toHaveCount(0)
      await tools.getByRole('button', { name: '끔', exact: true }).click()
      await expect(page.locator('.ed-point').first()).toBeVisible()
    })
  } finally {
    await fixture.dispose()
  }
})

async function checkProposal(recheck: boolean): Promise<void> {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('검사 제안 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const asset = await createAsset(fixture.library, { kind: 'character', method: 'pixel', name: '돌 모자' })
    const image = blankImage(48, 52)
    for (let y = 12; y < 41; y++) for (let x = 12; x < 35; x++) setPixel(image, x, y, rock)
    const doc = pixelDocument(48, 52, [rock, spray], await asset.blobs.put(encodePng(image), 'png'))
    const clean = new StageStore<PixelDocument>(asset, '03-clean')
    await clean.createDraft(doc, 'human')
    const version = await clean.commitVersion('human')
    const hash = documentHash(doc)
    const frameId = doc.frames[0].id
    const proposal: Proposal = { id: 'w87-smooth', label: '모자 둘레', reason: '모자 둘레 정리', layerId: 'body', frameId,
      cells: [19, 20, 21, 22].map(x => ({ x, y: 12, before: rock, after: spray })) }
    const check: StageCheck = { id: 'w87-smooth', label: '모자 둘레', level: 'notice', ok: false, text: '밝은 단을 정리합니다.',
      amount: '4픽셀', cells: proposal.cells.map(({ x, y }) => ({ x, y })), cellCount: 4, frameId, candidateId: null, proposalId: proposal.id }
    await mkdir(join(clean.dir, 'checks'), { recursive: true })
    await writeFile(join(clean.dir, 'checks', hash + '.json'), JSON.stringify({ documentHash: hash, checks: [check], proposals: [proposal] }))
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(doc, 'human', { inputs: [{ assetId: asset.meta.assetId, stageId: '03-clean', version: version.version, hash }], startedFrom: null })
    await writeTestSettings(fixture.userData)

    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name: '돌 모자', exact: true }).click()
    await page.getByRole('button', { name: '직접 고치기', exact: true }).click()
    const editor = page.locator('.ws').filter({ has: page.locator('.ed-hit') }).last()
    const color = async (x: number): Promise<string | null> => {
      const { document } = await touch.readDraft()
      const layer = document.layers.find(({ id }) => id === 'body')
      const cel = layer?.kind === 'pixel' ? layer.cels[frameId] : null
      return cel ? pixelAt(decodePng(await asset.blobs.get(cel.image)), x - cel.x, 12 - cel.y) : null
    }
    await viewCommand(page, '화면에 맞추기')
    const area = (await editor.locator('.ws-canvas-area').boundingBox())!
    const art = (await editor.locator('.ed-art').boundingBox())!
    expect(art.x).toBeGreaterThanOrEqual(area.x)
    expect(art.y).toBeGreaterThanOrEqual(area.y)
    expect(art.x + art.width).toBeLessThanOrEqual(area.x + area.width)
    expect(art.y + art.height).toBeLessThanOrEqual(area.y + area.height)
    await editor.getByRole('button', { name: spray, exact: true }).click()
    await clickPixel(editor, 19, 12)
    await expect.poll(() => color(19)).toBe(spray)
    await editor.locator('.ws-checks-btn').click()
    const checks = page.getByRole('dialog', { name: '검사 목록', exact: true })
    await checks.getByRole('button', { name: /모자 둘레/ }).click()
    const proposalPanel = page.getByRole('dialog', { name: '픽셀 정리 제안', exact: true })
    await expect(proposalPanel.getByText('이미 바뀐 픽셀 1개 뺌')).toBeVisible()
    await expect(proposalPanel.getByText('남은 3픽셀 · (20, 12)')).toBeVisible()
    await expect(proposalPanel.getByRole('img', { name: '원래 색 ' + rock })).toBeVisible()
    await expect(proposalPanel.getByRole('img', { name: '제안 색 ' + spray })).toBeVisible()
    await shot(page, 'EditorCheckProposal')
    await proposalPanel.getByRole('button', { name: '건너뛰기', exact: true }).click()
    await expect(proposalPanel.getByText('남은 2픽셀 · (21, 12)')).toBeVisible()
    await proposalPanel.getByRole('button', { name: '이 픽셀 받기', exact: true }).click()
    await expect(proposalPanel.getByText('남은 1픽셀 · (22, 12)')).toBeVisible()
    await expect.poll(() => color(21)).toBe(spray)
    expect(await color(20)).toBe(rock)
    if (recheck) {
      const again = proposalPanel.getByRole('button', { name: '다시 검사', exact: true })
      const stale = proposalPanel.getByText('지난 검사 제안 · 다시 검사하면 새로 계산', { exact: true })
      await expect(stale).toBeVisible()
      await again.click()
      const currentHash = documentHash((await touch.readDraft()).document)
      await expect.poll(async () => {
        const report = await readStageArtifacts(touch, currentHash)
        return report ? {
          checksFound: report.checks.length > 0,
          previousProposalFound: report.proposals.some(({ id }) => id === proposal.id)
        } : proposalPanel.locator('.ed-check-recheck .dim-text').textContent()
      }, { timeout: 20_000 }).toEqual({ checksFound: true, previousProposalFound: false })
      await expect(again).toHaveAttribute('title', '검사 값 모두 지금 작업본 것')
      await expect(stale).toHaveCount(0)
      await expect(proposalPanel.getByText('모자 둘레', { exact: false })).toHaveCount(0)
    }
    await proposalPanel.getByRole('button', { name: '닫기', exact: true }).click()
    await checks.getByRole('button', { name: '닫기', exact: true }).click()
    await editor.getByRole('button', { name: /^되돌리기/ }).click()
    await expect.poll(() => color(21)).toBe(rock)
    expect(await color(19)).toBe(spray)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
}

test('W87 손질 상태줄에서 검사 제안 열기, 셀 건너뛰기·받기', async () => {
  await checkProposal(false)
})

test('W87 다시 검사 뒤 새 결과와 지난 제안 확인', async () => {
  test.skip(!process.env.AIXEL_TEST_PYTHON, '다시 검사에는 Pillow와 NumPy가 설치된 Python이 필요합니다.')
  await checkProposal(true)
})

test('W87 레이어 보기 투명도를 다시 열어도 유지하고 한 장을 시간표 없이 견주기', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('한 장 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const picture = async (name: string, width: number, height: number, color: string) => {
      const image = blankImage(width, height)
      for (let y = 4; y < height - 4; y++) {
        for (let x = 4; x < width - 4; x++) {
          if (Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2) < height / 2 - 3) setPixel(image, x, y, color)
        }
      }
      const input = join(fixture.library.root, '..', name + '.png')
      await writeFile(input, encodePng(image))
      return importPicture(fixture.library, input, { name })
    }
    const { assetId } = await picture('달', 32, 24, rock)
    await picture('별', 24, 16, spray)
    const stage = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), '04-touch')
    const hash = async () => documentHash((await stage.readDraft()).document)
    const open = async () => {
      app = await electron.launch(fixture.launch)
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 860 })
      await page.getByRole('button', { name: '달', exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기', exact: true }).click()
      return page
    }
    const opacityDialog = async (page: Page) => {
      await page.getByRole('button', { name: '편집', exact: true }).click()
      await page.getByRole('menu', { name: '편집', exact: true }).getByText('고른 레이어 보기 투명도', { exact: true }).click()
      return page.getByRole('dialog', { name: '레이어 보기 투명도', exact: true })
    }
    const alpha = (page: Page, x: number, y: number) => page.locator('canvas.ed-layer').first().evaluate((canvas: HTMLCanvasElement, [cx, cy]) => {
      const zoom = canvas.width / 32
      return canvas.getContext('2d')?.getImageData(Math.floor((cx + 0.5) * zoom), Math.floor((cy + 0.5) * zoom), 1, 1).data[3]
    }, [x, y])
    await writeTestSettings(fixture.userData)
    let page = await open()
    await expect(page.locator('.ws-timeline')).toHaveCount(0)
    const original = await hash()
    const dialog = await opacityDialog(page)
    await dialog.getByRole('slider', { name: '보기 투명도' }).fill('40')
    await dialog.getByRole('button', { name: '닫기' }).click()
    await expect.poll(() => alpha(page, 16, 12)).toBe(102)
    expect(await hash()).toBe(original)
    const zoom = Number((await page.locator('.ws-info').innerText()).match(/(\d+)배/)?.[1])
    const hit = await page.locator('.ed-hit').boundingBox()
    if (!hit) throw new Error('편집 칸이 보이지 않습니다.')
    await page.getByRole('button', { name: rock, exact: true }).click()
    await page.mouse.move(hit.x + 6.5 * zoom, hit.y + 12.5 * zoom)
    await page.mouse.down()
    await expect.poll(() => alpha(page, 6, 12)).toBe(255)
    await page.mouse.up()
    await expect.poll(() => alpha(page, 6, 12)).toBe(102)
    await expect.poll(hash).not.toBe(original)
    await app?.close()

    page = await open()
    const reopened = await opacityDialog(page)
    await expect(reopened.getByRole('slider', { name: '보기 투명도' })).toHaveValue('40')
    await reopened.getByRole('button', { name: '닫기' }).click()
    await expect.poll(() => alpha(page, 6, 12)).toBe(102)
    await viewCommand(page, '다른 대상과 견주기')
    await page.getByRole('combobox', { name: '견줄 것' }).selectOption({ label: '별 · 24 × 16' })
    await page.getByRole('button', { name: '나란히', exact: true }).click()
    await viewCommand(page, '1배 미리 보기')
    await expect(page.locator('.ed-ws-comparison img.px')).toHaveCount(2)
    await expect(page.locator('.ws-timeline')).toHaveCount(0)
    await shot(page, 'EditorPreview')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W87 좁은 작업 화면의 선택 편집, 컷별 밑바탕, 외부 저장 충돌', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('두 컷 손질')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const image = blankImage(24, 16)
    setPixel(image, 3, 3, rock)
    setPixel(image, 4, 3, spray)
    const input = join(fixture.library.root, '..', 'source.png')
    await writeFile(input, encodePng(image))
    const { assetId } = await importPicture(fixture.library, input, { name: '두 컷 그림' })
    const asset = await openAsset(fixture.library, assetId)
    const stage = new StageStore<PixelDocument>(asset, '04-touch')
    const draft = async () => (await stage.readDraft()).document
    const before = await draft()
    const second = duplicateFrame(before, 'f1')
    await stage.applyEdit({ author: 'human', reason: '컷 복제', baseHash: documentHash(before), changes: second.changes })
    const ref = blankImage(24, 16)
    setPixel(ref, 7, 7, spray)
    const withSecond = await draft()
    const underlay = addReferenceLayer(withSecond, await asset.blobs.put(encodePng(ref), 'png'), '밑그림', second.frameId)
    await stage.applyEdit({ author: 'human', reason: '컷 2 밑바탕', baseHash: documentHash(withSecond), changes: underlay.changes })
    const hash = async () => documentHash(await draft())
    const at = async (frameId: string, x: number, y: number) => {
      const doc = await draft()
      const body = doc.layers.find(({ id }) => id === 'body')!
      const grid = await layerGrid(doc, { blobs: asset.blobs }, body, frameId)
      return grid.cells[y * doc.width + x]
    }

    await writeTestSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.evaluate(() => localStorage.setItem('aixel.editor.popKeysIntro', '1'))
    const open = async () => {
      await page.getByRole('button', { name: '두 컷 그림', exact: true }).click()
      await page.getByRole('button', { name: '직접 고치기', exact: true }).click()
      await expect(page.locator('.ed-hit')).toBeVisible()
    }
    await open()
    const cuts = page.locator('.wt-cut')
    await cuts.first().click()
    await expect(cuts.first()).toHaveAttribute('aria-pressed', 'true')
    const body = before.layers.find(({ id }) => id === 'body')!
    await page.locator('.ws-row').getByRole('button', { name: body.name, exact: true }).click()
    const box = (await page.locator('.ed-hit').boundingBox())!
    const zoom = box.width / 24
    const point = (x: number, y: number): [number, number] => [box.x + (x + 0.5) * zoom, box.y + (y + 0.5) * zoom]
    await page.mouse.move(...point(9, 8))
    await page.keyboard.press('p')
    const palette = page.getByRole('group', { name: '마우스 옆 팔레트' })
    const pop = await palette.boundingBox()
    expect(pop?.x).toBeGreaterThan(point(9, 8)[0])
    await palette.getByRole('button', { name: spray, exact: true }).click()
    await expect(palette).toBeHidden()
    await page.mouse.move(...point(9, 8))
    await page.keyboard.press('t')
    await expect(page.getByRole('group', { name: '마우스 옆 도구' })).toBeVisible()
    await page.keyboard.press('m')
    await expect(page.getByRole('group', { name: '마우스 옆 도구' })).toBeHidden()

    await page.mouse.move(...point(3, 3))
    await page.mouse.down()
    await page.mouse.move(...point(4, 3))
    await page.mouse.up()
    const region = page.getByRole('toolbar', { name: '고른 영역' })
    const actions = await region.boundingBox()
    expect(actions!.x + actions!.width).toBeLessThanOrEqual(1280)
    const original = await hash()
    await region.getByRole('button', { name: /^좌우 뒤집기/ }).press('Enter')
    await expect.poll(() => at('f1', 3, 3)).toBe(spray)
    expect(await at(second.frameId, 3, 3)).toBe(rock)
    await page.getByRole('button', { name: '되돌리기', exact: true }).click()
    await expect.poll(hash).toBe(original)
    await page.keyboard.press('Escape')

    const dragSelected = async () => {
      await page.mouse.click(...point(3, 3))
      await expect(region).toBeVisible()
      await page.mouse.move(...point(3, 3))
      await page.mouse.down()
      await page.mouse.move(...point(3, 4))
    }
    await dragSelected()
    await page.keyboard.press('.')
    await expect(cuts.nth(1)).toHaveAttribute('aria-pressed', 'true')
    await page.mouse.up()
    await expect(page.locator('.ws-note')).toContainText('컷 바꿈 · 영역 끌기 취소함')
    expect(await hash()).toBe(original)
    await page.keyboard.press('Escape')
    await dragSelected()
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(page.locator('.ws-note')).toContainText('영역 끌기 취소함')
    expect(await hash()).toBe(original)

    await page.keyboard.press('b')
    await page.locator('.ws-row').getByRole('button', { name: '밑그림', exact: true }).click()
    await clickPixel(page, 7, 7)
    await expect(page.locator('.ed-msg-refused')).toContainText('밑바탕 레이어입니다')
    expect(await hash()).toBe(original)
    await page.locator('.ws-row').getByRole('button', { name: body.name, exact: true }).click()
    await cuts.first().click()
    await expect(cuts.first()).toHaveAttribute('aria-pressed', 'true')
    await page.keyboard.press('u')
    await clickPixel(page, 7, 7)
    await expect(page.locator('.ws-note')).toContainText('컷 2 밑바탕')
    expect(await hash()).toBe(original)
    await cuts.nth(1).click()
    await expect(cuts.nth(1)).toHaveAttribute('aria-pressed', 'true')
    await clickPixel(page, 7, 7)
    await expect.poll(() => at(second.frameId, 7, 7)).toBe(spray)
    expect(await at('f1', 7, 7)).toBeNull()
    await page.keyboard.press('u')

    const save = await pauseIpc(app, EDITOR_IPC.act, { before: true })
    await clickPixel(page, 9, 9)
    await save.wait()
    const conflicting: CellsChange = { type: 'cells', layerId: 'body', frameId: second.frameId, cells: [{ x: 9, y: 9, before: null, after: rock }] }
    await stage.applyEdit({ author: 'run:r7-codex', reason: '다른 창에서 같은 픽셀', baseHash: await hash(), changes: [conflicting] })
    await save.resume()
    await expect(page.locator('.ed-msg-refused')).toBeVisible()
    expect(await at(second.frameId, 9, 9)).toBe(rock)
    await page.getByRole('button', { name: '라이브러리', exact: true }).click()
    await open()
    await expect(cuts.nth(1)).toHaveAttribute('aria-pressed', 'true')
    const savedColor = page.locator('canvas.ed-layer').first().evaluate((node: HTMLCanvasElement) => {
      const z = node.width / 24
      return Array.from(node.getContext('2d')!.getImageData(Math.floor(9.5 * z), Math.floor(9.5 * z), 1, 1).data)
    })
    expect(await savedColor).toEqual([107, 98, 90, 255])
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('컷 전환 중 첫 획을 막고 재시도는 새 컷에만 저장한다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('빠른 컷 전환')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const image = blankImage(24, 16)
    for (let x = 3; x < 10; x++) setPixel(image, x, 3, rock)
    const input = join(fixture.library.root, '..', 'source.png')
    await writeFile(input, encodePng(image))
    const { assetId } = await importPicture(fixture.library, input, { name: '두 컷 그림' })
    const asset = await openAsset(fixture.library, assetId)
    const stage = new StageStore<PixelDocument>(asset, '04-touch')
    const before = (await stage.readDraft()).document
    const second = duplicateFrame(before, 'f1')
    await stage.applyEdit({ author: 'human', reason: '컷 복제', baseHash: documentHash(before), changes: second.changes })
    const at = async (frame: string, x: number) => {
      const doc = (await stage.readDraft()).document
      const body = doc.layers.find(({ id }) => id === 'body')!
      const grid = await layerGrid(doc, { blobs: asset.blobs }, body, frame)
      return grid.cells[3 * doc.width + x]
    }
    await writeTestSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.evaluate(() => localStorage.setItem('aixel.editor.popKeysIntro', '1'))
    await page.getByRole('button', { name: '두 컷 그림', exact: true }).click()
    await page.getByRole('button', { name: '직접 고치기', exact: true }).click()
    await expect(page.locator('.ed-hit')).toBeVisible()
    const body = before.layers.find(({ id }) => id === 'body')!
    await page.locator('.ws-row').getByRole('button', { name: body.name, exact: true }).click()
    await page.keyboard.press('e')
    const frames = ['f1', second.frameId]
    const cuts = page.locator('.wt-cut')
    await expect(cuts.first()).toHaveAttribute('aria-pressed', 'true')
    for (let round = 0; round < 7; round++) {
      const target = (round + 1) % 2
      const x = 3 + round
      const gate = await pauseIpc(app, EDITOR_IPC.act)
      try {
        await cuts.nth(target).click()
        await gate.wait()
        await clickPixel(page, x, 3)
        await expect(page.locator('.ws-note')).toContainText('컷 바꾸는 중 · 다시 칠하기')
        expect(await at(frames[0], x)).toBe(rock)
        expect(await at(frames[1], x)).toBe(rock)
      } finally {
        await gate.resume()
      }
      await expect(cuts.nth(target)).toHaveAttribute('aria-pressed', 'true')
      await clickPixel(page, x, 3)
      await expect.poll(() => at(frames[target], x)).toBe(null)
      expect(await at(frames[1 - target], x)).toBe(rock)
    }
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
