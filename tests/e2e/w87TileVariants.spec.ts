import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { AssetHandle } from '../../src/core/asset'
import { finishEdit } from '../../src/core/kinds/finishChanges'
import { framePng } from '../../src/core/kinds/run'
import { exportTileFiles } from '../../src/core/kinds/tileExport'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { pinnedAssetInputs } from '../../src/core/stages/assetInputs'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { changeTileVariant } from '../../src/core/stages/tileEdits'
import { RUN_IPC } from '../../src/shared/runs'
import { STAGE_IPC } from '../../src/shared/stages'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import { pauseIpc, prepareTaskFixture, writeTestSettings } from './taskFixture'
import { currentStage, openStage as openWorkspaceStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { pythonPath, resourceRoot: resolve('.') }
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })
const stageTarget = (asset: AssetHandle, stageId = '05-tileset') => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId })

async function publishMaterial(asset: AssetHandle, colors: string[], updated = false) {
  const tile = blankImage(16, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    setPixel(tile, x, y, colors[updated ? y % 2 : Number((x * 3 + y * 5) % 7 < 3)])
  }
  const document = pixelDocument(16, 16, colors, await asset.blobs.put(encodePng(tile), 'png'))
  document.finish = { kind: 'material', route: 'drafts', swatch: null }
  const store = new StageStore<PixelDocument>(asset, '05-material')
  const old = updated ? await store.readDraft() : null
  await store.replaceDraft(document, 'human', { inputs: [], startedFrom: null }, old)
  return store.commitVersion('human')
}

async function buildTileset(root: string, folder: string, layout: 16 | 47) {
  const makeMaterial = async (slot: 'upper' | 'lower', name: string, colors: string[]) => {
    const { asset } = await createKindAsset({ root, name, request: name, gameId: null, settings: {
      kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 }
    } })
    const version = await publishMaterial(asset, colors)
    const assetId = asset.meta.assetId
    return { asset, colors, choice: { slot, assetId, version: { assetId, stageId: '05-material', version: version.version, hash: version.documentHash } } }
  }
  const upper = await makeMaterial('upper', '잔디', ['#3c8c3c', '#f4e9d5'])
  const lower = await makeMaterial('lower', '모래', ['#9c5a32', '#e7cba4'])
  const tileset: TilesetSettings = { tileSize: 16, view: 'top-down', layout,
    upper: { source: 'asset', assetId: upper.choice.assetId }, lower: { source: 'asset', assetId: lower.choice.assetId } }
  const settings = { kind: 'tileset', tileset } as const
  const { asset } = await createKindAsset({ root, name: '잔디길', request: '잔디와 모래', gameId: null, settings,
    assetInputs: [upper.choice, lower.choice], nativeTiles: true })
  const target = stageTarget(asset)
  const store = new StageStore<PixelDocument>(asset, target.stageId)
  for (const stageId of ['01-design', '02-pixel', '03-clean', '04-touch', '05-tileset']) {
    const here = stageTarget(asset, stageId)
    const opened = await openStage(here)
    if (stageId !== '01-design' && stageId !== '04-touch') {
      const run = await prepareStageRun({ target: here, worker: { type: 'app', job: 'script', name: '픽셀 변환' },
        task: { kind: 'stage' }, seenDraftHash: opened.draft?.documentHash ?? null }, options)
      await acceptPixelStage(run, await runPixelStage(run, join(folder, stageId)), `${stageId}-run`)
    }
    await confirmStage(here, (await openStage(here)).draft!.documentHash)
  }
  return { asset, target, store, settings, updateMaterial: () => publishMaterial(upper.asset, upper.colors, true) }
}

async function finishOf(store: StageStore<PixelDocument>) {
  const draft = await store.readDraft()
  const finish = draft.document.finish
  if (finish?.kind !== 'tileset') throw new Error('마무리 타일이 없습니다.')
  return { ...draft, finish, documentHash: documentHash(draft.document) }
}

async function showTileset(page: Page) {
  await page.setViewportSize({ width: 1280, height: 760 })
  await button(page, '잔디길').click()
  await expect(currentStage(page)).toBeVisible()
  if (!(await currentStage(page).innerText()).includes('마무리')) await openWorkspaceStage(page, /^마무리/)
}

async function showSettings(page: Page) {
  await button(page, '편집').click()
  await page.getByRole('menuitem', { name: '작업 값·실행' }).click()
}

async function shot(page: Page, name: string) {
  const folder = process.env.AIXEL_E2E_SHOTS
  if (!folder) return
  await mkdir(folder, { recursive: true })
  await page.screenshot({ path: join(folder, `${name}.png`) })
}

test.skip(!pythonPath, '타일셋 실행에 Python이 필요합니다')

test('작업본을 유지한 채 타일셋의 확정한 판만 보낸다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('확정한 판 보내기')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { target, store } = await buildTileset(fixture.library.root, dirname(fixture.userData), 16)
    await changeTileVariant(target, 'upper', (await finishOf(store)).documentHash)
    const before = await finishOf(store)
    await writeTestSettings(fixture.userData, { agyDraw: false })
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await showTileset(page)
    await expect(page.locator('.ws-next')).toContainText('2판으로 확정')
    await button(page, '확정한 1판 보내기').click()
    await expect(page.getByRole('status').filter({ hasText: '보냈습니다' })).toBeVisible()
    expect((await finishOf(store)).documentHash).toBe(before.documentHash)
    expect((await openStage(target)).versions.map(v => [v.version, v.exportVersion])).toEqual([[1, 1]])
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W87 TileVar · 16장과 변형 줄에서 0 비율 저장, 재열기, 비교와 뒤집기', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('타일셋 변형 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { asset, target, store, settings } = await buildTileset(fixture.library.root, dirname(fixture.userData), 16)
    for (const side of ['upper', 'lower', 'lower', 'lower', 'lower', 'lower'] as const) {
      await changeTileVariant(target, side, (await finishOf(store)).documentHash)
    }
    expect(await pinnedAssetInputs(asset, (await finishOf(store)).origin!)).toEqual(expect.arrayContaining([
      expect.objectContaining({ slot: 'upper', version: 1 }), expect.objectContaining({ slot: 'lower', version: 1 })
    ]))
    await writeTestSettings(fixture.userData, { agyDraw: false })
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await showTileset(page)

    await button(page, '보기').click()
    await page.getByRole('menuitem', { name: '단계 화면', exact: true }).click()
    await button(page, '타일 작업으로 돌아가기').click()
    await expect(currentStage(page)).toContainText('마무리')

    const grid = page.getByRole('group', { name: '조각 격자' })
    const upper = page.getByRole('group', { name: '위 재질' })
    const lower = page.getByRole('group', { name: '아래 재질' })
    const add = button(page, '위 변형 더하기')
    const remove = button(page, '지우기')
    const flip = button(page, '좌우 뒤집기')
    const ratio = page.getByRole('textbox', { name: '직접 입력 비율' })
    const save = button(page, '비율 저장')
    await expect(grid.getByRole('button')).toHaveCount(16)
    await expect(grid).toHaveCSS('grid-template-columns', '48px 48px 48px 48px')
    await expect(upper).toContainText('잔디')
    await expect(lower).toContainText('모래')
    await expect(button(page, '아래 변형 더하기')).toBeDisabled()
    await expect(lower).toContainText('5장 다 참')
    await button(page, '위 기본').click()
    await expect(remove).toBeDisabled()
    await expect(remove).toHaveAttribute('title', '기본 타일은 지울 수 없음')
    await expect(ratio).toHaveValue('3')
    await expect(lower).toBeInViewport({ ratio: 1 })
    await expect(remove).toBeInViewport({ ratio: 1 })
    const gridBefore = await grid.boundingBox()
    const removeBefore = await remove.boundingBox()
    await shot(page, 'TileVar')

    await add.click()
    const added = button(page, '위 변형 2')
    await expect(added).toHaveAttribute('aria-pressed', 'true')
    await expect(flip).toBeDisabled()
    await expect(ratio).toHaveValue('1')
    expect(await grid.boundingBox()).toEqual(gridBefore)
    await expect(remove).toBeEnabled()
    expect(await remove.boundingBox()).toEqual(removeBefore)
    const copied = await finishOf(store)
    const png = (cut: string) => framePng(asset, copied.document, cut)
    expect(await png(copied.finish.variants.upper[1])).toEqual(await png(copied.finish.tiles.at(-1)!))
    await shot(page, 'TileVarAdded')

    await ratio.fill('4294967295')
    await expect(save).toBeDisabled()
    await expect(ratio).toHaveAttribute('aria-invalid', 'true')
    await button(page, '안 씀').click()
    await expect(ratio).toHaveValue('0')
    await save.click()
    await expect.poll(async () => (await finishOf(store)).finish.weights?.upper).toEqual([3, 1, 0])
    await expect(added).toHaveAttribute('title', '위 변형 2 · 비율 0 · 방에서 0곳')

    await showSettings(page)
    const settingsDialog = page.getByRole('dialog')
    await expect(settingsDialog).toBeVisible()
    await expect(settingsDialog.locator('.tile-kind-card')).toHaveCount(0)
    await settingsDialog.getByRole('button', { name: '닫기', exact: true }).click()
    await expect(settingsDialog).toHaveCount(0)

    await button(page, '라이브러리').click()
    await showTileset(page)
    await added.click()
    await expect(ratio).toHaveValue('0')

    // The exporter requires each copy to differ from its base by at least four interior pixels.
    const saved = await finishOf(store)
    const layer = saved.document.layers.find(({ kind }) => kind === 'pixel')!
    const changes: CellsChange[] = []
    for (const side of ['upper', 'lower'] as const) {
      for (const [index, frameId] of saved.finish.variants[side].entries()) {
        const image = decodePng(await framePng(asset, saved.document, frameId))
        const cells = Array.from({ length: 6 }, (_, cell) => {
          const x = 4 + cell
          const y = 4 + index
          const before = pixelAt(image, x, y)
          const after = saved.document.palette.find((color) => color !== before)!
          return { x, y, before, after }
        })
        changes.push({ type: 'cells', layerId: layer.id, frameId, cells })
      }
    }
    await store.saveEdit({ author: 'human', reason: '내보내기용 변형 픽셀 변경', baseHash: saved.documentHash, changes })
    const version = await store.commitVersion('human')
    const exported = await exportTileFiles(asset, version, settings, saved.finish, { ...options, workRoot: dirname(fixture.userData) })
    const json = exported.files.find(({ path }) => path === 'tileset.json')
    expect(JSON.parse(Buffer.from(json!.bytes).toString()).variants.weights.upper).toEqual([3, 1, 0])
    await button(page, '라이브러리').click()
    await showTileset(page)
    await added.click()
    await remove.click()
    await expect(added).toHaveCount(0)

    await button(page, '조각 7').click()
    const tile = await finishOf(store)
    const cut = tile.finish.tiles[6]
    const before = decodePng(await framePng(asset, tile.document, cut))
    await flip.click()
    await expect(page.getByRole('img', { name: '바꾸기 전' })).toBeVisible()
    await expect(page.getByRole('img', { name: '바꾼 뒤', exact: true })).toBeVisible()
    await expect(page.getByText(/재질 어긋남 [1-9]\d*픽셀 · 빨간 표시/)).toBeVisible()
    const opacity = page.getByRole('slider', { name: '뒤 그림 투명도' })
    await expect(opacity).toBeDisabled()
    await button(page, '겹쳐 보기').click()
    await expect(opacity).toBeEnabled()
    await opacity.fill('35')
    await button(page, '적용').click()
    await expect(button(page, '적용')).toHaveCount(0)
    const after = decodePng(await framePng(asset, (await finishOf(store)).document, cut))
    expect(after.data).not.toEqual(before.data)
    for (let y = 0; y < before.height; y++) for (let x = 0; x < before.width; x++) {
      expect(pixelAt(after, x, y)).toBe(pixelAt(before, before.width - 1 - x, y))
    }
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W87 TileVar · 47장의 아래 바탕과 재질별 합 0 방지', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('47장 타일셋 변형 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { store } = await buildTileset(fixture.library.root, dirname(fixture.userData), 47)
    await writeTestSettings(fixture.userData, { agyDraw: false })
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await showTileset(page)
    const grid = page.getByRole('group', { name: '조각 격자' })
    await expect(grid.getByRole('button')).toHaveCount(48)
    await expect(grid.getByRole('button', { name: '빈칸 · 아래 바탕' })).toBeInViewport({ ratio: 1 })
    await expect(page.getByRole('group', { name: '아래 재질' })).toBeInViewport({ ratio: 1 })
    await button(page, '아래 기본').click()
    await expect(button(page, '좌우 뒤집기')).toBeDisabled()
    await button(page, '안 씀').click()
    await expect(page.getByRole('alert')).toHaveText('재질별 비율 합 · 1–4,294,967,295')
    await expect(button(page, '비율 저장')).toBeDisabled()
    await button(page, '아래 변형 더하기').click()
    await expect(button(page, '아래 변형 1')).toHaveAttribute('aria-pressed', 'true')
    await button(page, '안 씀').click()
    await button(page, '비율 저장').click()
    await expect.poll(async () => (await finishOf(store)).finish.weights?.lower).toEqual([3, 0])
    await shot(page, 'TileVar47')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W87 TileVar · 비율 없는 변형의 기본값 표시와 저장', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('기본 비율 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { target, store } = await buildTileset(fixture.library.root, dirname(fixture.userData), 16)
    for (const side of ['upper', 'lower', 'lower'] as const) {
      await changeTileVariant(target, side, (await finishOf(store)).documentHash)
    }
    const draft = await finishOf(store)
    await store.saveEdit({ author: 'human', reason: '이전 작업본의 비율 없음', baseHash: draft.documentHash,
      changes: [finishEdit(draft.document, { ...draft.finish, weights: null })] })
    await writeTestSettings(fixture.userData, { agyDraw: false })
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await showTileset(page)

    for (const [name, weight, uses] of [['위 기본', 3, 20], ['위 변형 1', 2, 0], ['아래 기본', 3, 11], ['아래 변형 1', 1, 0], ['아래 변형 2', 1, 0]] as const) {
      await expect(button(page, name)).toHaveAttribute('title', `${name} · 비율 ${weight} · 방에서 ${uses}곳`)
    }
    const ratio = page.getByRole('textbox', { name: '직접 입력 비율' })
    await button(page, '아래 변형 2').click()
    await expect(ratio).toHaveValue('1')
    await button(page, '위 변형 1').click()
    await expect(ratio).toHaveValue('2')
    await button(page, '안 씀').click()
    await button(page, '비율 저장').click()
    await expect(button(page, '위 변형 1')).toHaveAttribute('title', '위 변형 1 · 비율 0 · 방에서 0곳')
    expect((await finishOf(store)).finish.weights).toEqual({ upper: [3, 0], lower: [3, 1, 1] })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W87 TileVar · 화면을 연 응답이 늦게 와도 지운 변형과 뒤집기 비교를 되돌리지 않는다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('타일셋 늦은 열기')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { target, store } = await buildTileset(fixture.library.root, dirname(fixture.userData), 16)
    await changeTileVariant(target, 'upper', (await finishOf(store)).documentHash)
    await writeTestSettings(fixture.userData, { agyDraw: false })
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await showTileset(page)
    await openWorkspaceStage(page, /^손질/)
    const opening = await pauseIpc(app, STAGE_IPC.open)
    await openWorkspaceStage(page, /^마무리/)
    await opening.wait()
    const variant = button(page, '위 변형 1')
    await variant.click()
    await button(page, '지우기').click()
    await expect(variant).toHaveCount(0)
    await button(page, '조각 7').click()
    await button(page, '좌우 뒤집기').click()
    const before = page.getByRole('img', { name: '바꾸기 전' })
    await expect(before).toBeVisible()
    await opening.resume()
    // A read-only answer sent after the held one: the screen has taken both. (Opening the stage again would push it anew.)
    await page.evaluate((t) => window.aixelStages.listStages(t), target)
    await expect(variant).toHaveCount(0)
    await expect(before).toBeVisible()
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W87 TileVar · 변형을 지운 뒤 자동 검사를 보내는 동안에도 뒤집기를 누를 수 있다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('타일셋 자동 검사 중 뒤집기')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { target, store } = await buildTileset(fixture.library.root, dirname(fixture.userData), 16)
    await changeTileVariant(target, 'upper', (await finishOf(store)).documentHash)
    await writeTestSettings(fixture.userData, { agyDraw: false })
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await showTileset(page)
    const starting = await pauseIpc(app, RUN_IPC.start, { before: true })
    const variant = button(page, '위 변형 1')
    await variant.click()
    await button(page, '지우기').click()
    await expect(variant).toHaveCount(0)
    await starting.wait()
    await button(page, '조각 7').click()
    await button(page, '좌우 뒤집기').click({ timeout: 5000 })
    await expect(page.getByRole('img', { name: '바꾸기 전' })).toBeVisible()
    await starting.resume()
    // The check itself still runs, and leaves the comparison as it is.
    await expect.poll(() => page.evaluate(async (t) => {
      const read = await window.aixelStages.listStages(t)
      return read.ok && read.stages.find(({ def }) => def.id === t.stageId)?.checks?.checks.some(({ amount }) => amount === '다시 검사 필요')
    }, target), { timeout: 20_000 }).toBe(false)
    await expect(page.getByRole('img', { name: '바꾸기 전' })).toBeVisible()
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W203 · 자동 검사를 보내는 동안 그림이 또 바뀌면 거절된 검사를 알리지 않고 새 그림을 검사한다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('타일셋 자동 검사 중 또 고치기')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { target, store } = await buildTileset(fixture.library.root, dirname(fixture.userData), 16)
    await changeTileVariant(target, 'upper', (await finishOf(store)).documentHash)
    await writeTestSettings(fixture.userData, { agyDraw: false })
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await showTileset(page)
    const starting = await pauseIpc(app, RUN_IPC.start, { before: true })
    const variant = button(page, '위 변형 1')
    await variant.click()
    await button(page, '지우기').click()
    await expect(variant).toHaveCount(0)
    await starting.wait()
    await button(page, '위 변형 더하기').click()
    await expect(variant).toBeVisible()
    const again = await pauseIpc(app, RUN_IPC.start, { before: true })
    await starting.resume()
    await again.wait()
    await expect(page.getByText('실행하려던 사이 작업본이 바뀌었습니다')).toHaveCount(0)
    await again.resume()
    await expect.poll(() => page.evaluate(async (t) => {
      const read = await window.aixelStages.listStages(t)
      return read.ok && read.stages.find(({ def }) => def.id === t.stageId)?.checks?.checks.some(({ amount }) => amount === '다시 검사 필요')
    }, target), { timeout: 20_000 }).toBe(false)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W87 TileVar · 변형 추가·삭제 응답을 기다리는 동안 바꾼 선택 유지', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('변형 저장 중 선택 시험')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { target, store } = await buildTileset(fixture.library.root, dirname(fixture.userData), 16)
    await changeTileVariant(target, 'lower', (await finishOf(store)).documentHash)
    await writeTestSettings(fixture.userData, { agyDraw: false })
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await showTileset(page)

    const add = button(page, '위 변형 더하기')
    const added = button(page, '위 변형 1')
    const piece = button(page, '조각 7')
    const adding = await pauseIpc(app, STAGE_IPC.addTileVariant)
    await add.click()
    await adding.wait()
    await piece.click()
    await expect(piece).toHaveAttribute('aria-pressed', 'true')
    await adding.resume()
    await expect(added).toBeVisible()
    await expect(piece).toHaveAttribute('aria-pressed', 'true')

    await added.click()
    const removing = await pauseIpc(app, STAGE_IPC.removeTileVariant)
    await button(page, '지우기').click()
    await removing.wait()
    const lower = button(page, '아래 변형 1')
    await lower.click()
    await expect(lower).toHaveAttribute('aria-pressed', 'true')
    await removing.resume()
    await expect(added).toHaveCount(0)
    await expect(lower).toHaveAttribute('aria-pressed', 'true')
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

for (const result of ['kept', 'lost'] as const) {
  test(`W87 TileVar · 새 재질로 다시 만들기 (${result})`, async () => {
    registerBuiltinMethods()
    const fixture = await prepareTaskFixture('타일셋 다시 만들기 시험')
    let app: Awaited<ReturnType<typeof electron.launch>> | undefined
    try {
      const { asset, target, store, updateMaterial } = await buildTileset(fixture.library.root, dirname(fixture.userData), 16)
      const draft = await finishOf(store)
      if (result === 'kept') {
        await store.saveEdit({ author: 'human', reason: '비율 저장', baseHash: draft.documentHash,
          changes: [finishEdit(draft.document, { ...draft.finish, weights: { upper: [3], lower: [2] } })] })
      } else await changeTileVariant(target, 'upper', draft.documentHash)
      await updateMaterial()
      await writeTestSettings(fixture.userData, { agyDraw: false })
      app = await electron.launch(fixture.launch)
      const page = await app.firstWindow()
      await showTileset(page)
      await showSettings(page)
      await button(page, '타일셋까지 다시 만들기').click()
      await button(page, '작업본을 바꾸고 계속').click()
      const notice = page.locator('.tw-rebuild-note')
      await expect(notice).toContainText(result === 'kept' ? '변형 비율 옮김' : '이전 비율을 옮기지 못함', { timeout: 60_000 })
      await expect(notice).toBeInViewport({ ratio: 1 })
      await expect(page.getByRole('dialog')).toHaveCount(0)
      if (result === 'lost') {
        const session = await page.context().newCDPSession(page)
        // Other Electron workers can own the foreground window while this page tests keyboard focus.
        await session.send('Emulation.setFocusEmulationEnabled', { enabled: true })
        try {
          await button(page, '비율 정하기').click()
          await expect(page.getByRole('textbox', { name: '직접 입력 비율' })).toBeFocused()
        } finally {
          await session.detach()
        }
      }
      const saved = await finishOf(store)
      if (result === 'kept') expect(saved.finish.weights).toEqual({ upper: [3], lower: [2] })
      else expect(saved.finish.variants.upper).toEqual([])
      expect(await pinnedAssetInputs(asset, saved.origin!)).toEqual(expect.arrayContaining([
        expect.objectContaining({ slot: 'upper', version: 2 }), expect.objectContaining({ slot: 'lower', version: 1 })
      ]))
    } finally {
      await app?.close()
      await fixture.dispose()
    }
  })
}
