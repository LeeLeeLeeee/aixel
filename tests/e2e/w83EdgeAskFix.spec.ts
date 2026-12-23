// W83 E2fix (review-edgeai.md): 빈 곳 타일셋도 요청 가능, 16조각 탭 안에서 지난 단계로 가기(글 재질 · 두 재질), 검사 실패의 복구 길, 막힌 조각만 다시
// 요청이 실패해도 앞 결과와 실패 길이 함께, 받는 중에 탭을 옮겨도 받는 중, 받은 화면은 정리 그림.
import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { appendDesignCandidates, confirmStage, openStage as readStage } from '../../src/core/stages'
import { askEdge, takeAppShape } from '../../src/core/stages/edgePieces'
import { changeEdgeAsk, liveEdge } from '../../src/core/kinds/tileEdgeAsk'
import { EDGE_ASK_FILE, type TileEdgeAskFile } from '../../src/shared/tileEdgeAsk'
import { exists } from '../../src/core/fsx'
import { choiceRef } from '../../src/core/stages/assetInputs'
import { composedIsland } from '../../src/core/kinds/tileCompose'
import { tilesetIslandPieces } from '../../src/core/kinds/tileReferences'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import type { TilesetSettings } from '../../src/shared/tileKinds'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const python = process.env.AIXEL_TEST_PYTHON

function texture(base: [number, number, number], seed: number): Buffer {
  const image = blankImage(16, 16)
  let state = seed
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) {
    state = (state * 1103515245 + 12345) % 2147483648
    const k = state % 3 === 0 ? 24 : state % 3 === 1 ? -16 : 0
    setPixel(image, x, y, `#${base.map((c) => Math.max(0, Math.min(255, c + k)).toString(16).padStart(2, '0')).join('')}`)
  }
  return encodePng(image)
}

async function material(root: string, name: string, slot: 'upper' | 'lower', png: Buffer): Promise<AssetInputChoice> {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null,
    settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
  const { assetId } = asset.meta
  const image = decodePng(png)
  const colours = new Set<string>()
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) { const c = pixelAt(image, x, y); if (c) colours.add(c) }
  const doc = pixelDocument(image.width, image.height, [...colours], await asset.blobs.put(encodePng(image), 'png'))
  doc.finish = { kind: 'material', route: 'drafts', swatch: null }
  const stage = new StageStore<PixelDocument>(asset, '05-material')
  await stage.createDraft(doc, 'human')
  const version = await stage.commitVersion('human')
  return { slot, assetId, version: { assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
}

test('옛 16조각 결과에서 외딴 점을 확인하고 새 타일셋으로 갈 수 있다', async () => {
  test.skip(!python, '검사에 Python이 필요합니다')
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('외딴 점 표시')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const upper = await material(root, '모래', 'upper', texture([0xff, 0xce, 0x73], 3))
    const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16,
      upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'empty' } }
    const { asset } = await createKindAsset({ root, name: '뜬섬', request: '뜬섬', gameId: null, assetInputs: [upper],
      settings: { kind: 'tileset', tileset: settings } })
    const design = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const edge = await liveEdge(asset, settings, 3)
    const inputs = [choiceRef(upper)]
    const { image, band } = (await composedIsland(root, settings, inputs, undefined, edge))!
    const [base] = await appendDesignCandidates(design, [{ bytes: encodePng(image), inputs, tool: 'compose' }])
    await changeEdgeAsk(asset, settings, (file) => ({
      ...file, band: 3, text: '꽃가루', asked: { edge, base: base.id, text: '꽃가루', result: null, dropped: [] }
    }))
    const { width } = image
    const offsets = [-width - 1, -width, -width + 1, -1, 0, 1, width - 1, width, width + 1]
    const point = band.findIndex((allowed, i) => allowed !== 0 && offsets.every((d) => image.data[(i + d) * 4 + 3] === 0))
    expect(point).toBeGreaterThanOrEqual(0)
    const px = point % width, py = Math.floor(point / width)
    const at = tilesetIslandPieces(settings).find(({ x, y }) => px >= x && px < x + 16 && py >= y && py < y + 16)!
    setPixel(image, px, py, '#ffce73')
    await appendDesignCandidates(design, [{ bytes: encodePng(image), inputs, tool: 'codex', fromCandidate: base.id, band: true }])
    await mkdir(fixture.userData, { recursive: true })
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ agyDraw: false, pythonPath: python }))
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.getByRole('button', { name: '뜬섬', exact: true }).click()
    await openStage(page, '16조각')
    const toggle = page.getByRole('button', { name: '외딴 점 위치 보기' })
    await expect(toggle).toBeVisible({ timeout: 15_000 })
    const piece = page.getByRole('group', { name: '16조각', exact: true }).getByRole('button', { name: '조각 ' + at.mask, exact: true }).locator('img')
    const color = async () => pixelAt(decodePng(Buffer.from((await piece.getAttribute('src'))!.split(',')[1], 'base64')), px - at.x, py - at.y)
    await expect.poll(color).toBe('#ffce73')
    const original = await piece.getAttribute('src')
    await toggle.click()
    await expect.poll(color).toBe('#ff00ff')
    await toggle.click()
    await expect(piece).toHaveAttribute('src', original!)
    await expect(page.getByRole('button', { name: '같은 설정으로 새 타일셋 만들기', exact: true }).first()).toBeVisible()
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W83 aifit2: 받기 중 픽셀 맞춤이 실패하면 다시 요청하거나 앱이 만든 모양을 받는다', async () => {
  test.skip(!python, '검사와 받기에 Python이 필요합니다')
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('픽셀 맞춤 복구')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const upper = await material(root, '모래', 'upper', texture([0xff, 0xce, 0x73], 3))
    const lower = await material(root, '풀밭', 'lower', texture([0x43, 0x85, 0x75], 7))
    const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16,
      upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'asset', assetId: lower.assetId } }
    const { asset } = await createKindAsset({ root, name: '모래길', request: '모래길', gameId: null, assetInputs: [upper, lower], nativeTiles: true,
      settings: { kind: 'tileset', tileset: settings } })
    const design = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    await readStage(design)
    const { base } = await askEdge(design, 2, '가장자리에 풀')
    const readAsk = async () => JSON.parse(await readFile(join(asset.dir, EDGE_ASK_FILE), 'utf8')) as TileEdgeAskFile
    const inputs = [choiceRef(upper), choiceRef(lower)]
    const island = (await composedIsland(root, settings, inputs, undefined, (await readAsk()).asked!.edge, undefined, true))!
    const clean = encodePng(island.image)
    const [drawn] = await appendDesignCandidates(design, [{ bytes: clean, inputs, tool: 'codex', fromCandidate: base, band: true }])

    // Keep the preview valid. Only the real 02 run sees a transparent hole in the editable band.
    const files = dirname(fixture.userData)
    const retryPng = join(files, 'retry.png')
    await writeFile(retryPng, clean)
    const hole = island.band.findIndex((allowed, i) => allowed !== 0 && island.image.data[i * 4 + 3] === 255)
    expect(hole).toBeGreaterThanOrEqual(0)
    island.image.data[hole * 4 + 3] = 0
    const badPng = join(files, 'bad.png')
    await writeFile(badPng, encodePng(island.image))
    const wrapper = join(files, 'fit-python.sh')
    await writeFile(wrapper, `#!/bin/sh\nif [ "$#" -eq 3 ] && [ -f "${badPng}" ] && grep -q '"stageId": "02-pixel"' "$3/input.json"; then\n  cp "${badPng}" "$3/input.png" || exit 1\nfi\nexec "${python}" "$@"\n`)
    await chmod(wrapper, 0o755)
    const fake = await prepareFakeAi(files)
    await fake.setPlan({ designFile: retryPng })
    await mkdir(fixture.userData, { recursive: true })
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ agyDraw: false, defaultTool: 'codex', pythonPath: wrapper }))
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    await page.getByRole('button', { name: '모래길', exact: true }).click()
    await expect(page.locator('.ws-tabs .ws-tab-name').filter({ hasText: '16조각' })).toBeVisible()
    await openStage(page, '16조각')
    const next = page.locator('button.ws-next')
    const state = page.locator('.ws-state')
    const stopped = page.getByRole('alert').filter({ hasText: '받기 멈춤' })
    const acceptUntilStopped = async () => {
      await expect(state).toHaveText('결과 · 받기 전', { timeout: 30_000 })
      await next.click()
      await expect(state).toHaveText('받기 멈춤 · 픽셀', { timeout: 30_000 })
      await expect(stopped.getByRole('button', { name: '다시 요청', exact: true })).toBeVisible()
      await expect(stopped.getByRole('button', { name: '앱이 만든 모양으로 계속', exact: true })).toBeVisible()
      await expect(stopped).toContainText('견본 면에 빈 칸이 1개 있습니다.')
    }
    await acceptUntilStopped()
    const accepted = (await readAsk()).accepted
    expect(accepted?.candidateId).toBe(drawn.id)
    await expect(page.locator('.ws-note')).toHaveText('픽셀 맞춤 실패 · 다시 요청')
    await page.locator('.ws-checks-btn').click()
    const checks = page.getByRole('dialog', { name: '검사 목록' })
    expect(accepted?.stopped?.reason).toBeTruthy()
    await expect(checks.locator('.ws-check-text')).toHaveText(accepted!.stopped!.reason!)
    await checks.getByRole('button', { name: '닫기' }).click()
    await stopped.getByRole('button', { name: '다시 요청', exact: true }).click({ timeout: 5_000 })
    await acceptUntilStopped()
    const retried = await readAsk()
    expect(retried.asked?.base).not.toBe(base)
    expect(retried.accepted?.candidateId).not.toBe(drawn.id)

    await rm(badPng)
    await stopped.getByRole('button', { name: '앱이 만든 모양으로 계속', exact: true }).click()
    await expect(state).toHaveText('결과 · 받기 전', { timeout: 30_000 })
    await next.click()
    await expect(currentStage(page)).toHaveText('손질', { timeout: 30_000 })
    expect((await readAsk()).accepted).toMatchObject({ candidateId: retried.asked!.base, stopped: null })
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

test('W83 E2fix: 지난 단계로 가기 · 검사 실패 복구 · 재요청 실패는 앞 결과와 함께 · 받는 중 유지 · 받은 정리 그림', async () => {
  test.skip(!python, '검사와 받기에 Python이 필요합니다')
  test.setTimeout(420_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('16조각 고침')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const sandPng = texture([0xff, 0xce, 0x73], 3)
    const upper = await material(root, '모래', 'upper', sandPng)
    const lower = await material(root, '풀밭', 'lower', texture([0x43, 0x85, 0x75], 7))
    const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16,
      upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'asset', assetId: lower.assetId } }
    const { asset } = await createKindAsset({ root, name: '모래길', request: '모래길', gameId: null, assetInputs: [upper, lower], nativeTiles: true,
      settings: { kind: 'tileset', tileset: settings } })
    // Confirm a second native design so going back to the saved design doesn't rely on the old drawing path.
    const saved = await createKindAsset({ root, name: '돌섬', request: '돌섬', gameId: null, assetInputs: [upper, lower],
      settings: { kind: 'tileset', tileset: settings }, nativeTiles: true })
    const savedTarget = { root, assetId: saved.asset.meta.assetId, stageId: '01-design' }
    const savedDesign = await readStage(savedTarget)
    await confirmStage(savedTarget, savedDesign.draft!.documentHash)

    // An already saved empty-side request still shows its transparent material in the old workspace.
    await createKindAsset({ root, name: '뜬섬', request: '뜬섬', gameId: null, assetInputs: [upper],
      settings: { kind: 'tileset', tileset: { ...settings, lower: { source: 'empty' } } } })
    const pictures = dirname(fixture.userData)
    const fake = await prepareFakeAi(pictures)
    const settingsFile = join(fixture.userData, 'stage-settings.json')
    const useSettings = (pythonPath: string) => writeFile(settingsFile, JSON.stringify({ agyDraw: false, defaultTool: 'codex', pythonPath }))
    await mkdir(fixture.userData, { recursive: true })
    await useSettings(python!)
    app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env, QUIET_WINDOW: '1' } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1280, height: 720 })
    const state = (p: Page) => p.locator('.ws-state')
    const next = (p: Page) => p.locator('button.ws-next')
    const steps = page.getByRole('combobox', { name: '16조각 단계' })

    // ── 빈 곳: 「그림 없음」 막힘이 아니라 투명, 요청할 수 있음 ──
    await page.getByRole('button', { name: '뜬섬', exact: true }).click()
    await expect(page.locator('.ws-tabs .ws-tab-name').filter({ hasText: '16조각' })).toBeVisible()
    await openStage(page, '16조각')
    await expect(state(page)).toHaveText('요청 전')
    await expect(page.locator('.ep-side').filter({ hasText: '빈 곳' })).toContainText('투명')
    await expect(next(page)).toHaveText('같은 설정으로 새 타일셋 만들기')
    await expect(next(page)).toBeEnabled()
    await page.getByRole('button', { name: '라이브러리' }).first().click()

    // ── 확정한 합성 시안: 16조각 요청에서 확정한 디자인과 픽셀 단계로 갈 수 있음 ──
    await page.getByRole('button', { name: '돌섬', exact: true }).click()
    await expect(page.locator('.ws-tabs .ws-tab-name').filter({ hasText: '16조각' })).toBeVisible()
    await openStage(page, '16조각')
    await expect(currentStage(page)).toHaveText('16조각')
    await expect(steps).toHaveValue('request')
    await expect(steps.locator('option')).toHaveText(['16조각 요청', '디자인 · 끝', '픽셀', '정리'])
    await steps.selectOption('01-design')
    await expect(steps).toHaveValue('01-design')
    await expect(state(page)).toHaveText('확정함')
    await expect(currentStage(page)).toHaveText('16조각')
    await steps.selectOption('02-pixel')
    await expect(steps).toHaveValue('02-pixel')
    await page.getByRole('button', { name: '라이브러리' }).first().click()

    // ── 두 재질: 「16조각 요청」과 디자인 단계 사이를 오감 ──
    await page.getByRole('button', { name: '모래길', exact: true }).click()
    await expect(page.locator('.ws-tabs .ws-tab-name').filter({ hasText: '16조각' })).toBeVisible()
    await openStage(page, '16조각')
    await expect(state(page)).toHaveText('요청 전')
    await expect(steps).toHaveValue('request')
    await steps.selectOption('01-design')
    await expect(steps).toHaveValue('01-design')
    await expect(page.getByRole('combobox', { name: '허용 띠' })).toHaveCount(0)
    await steps.selectOption('request')
    await expect(state(page)).toHaveText('요청 전')

    // ── 검사 자체가 실패(Python 없음): 검사 못 함과 네 길 → Python을 되돌려 다시 검사 → 막힘 ──
    await page.getByRole('textbox', { name: '요청 글' }).fill('경계에 풀')
    await page.getByRole('textbox', { name: '요청 글' }).blur()
    const askBase = async () => {
      const view = (await readStage({ root, assetId: asset.meta.assetId, stageId: '01-design' })).design!
      return view.candidates.at(-1)!
    }
    // The native result is accepted at 1:1. Fail only the Python preview inspection.
    const failedCheck = join(pictures, 'failed-check.sh')
    await writeFile(failedCheck, `#!/bin/sh\nif [ "$3" = "--edge-check" ]; then exit 1; fi\nexec "${python}" "$@"\n`)
    await chmod(failedCheck, 0o755)
    const drawnPng = join(pictures, 'edge-ai.png')
    await fake.setPlan({ nativeBoundary: true })
    await useSettings(failedCheck)
    await next(page).click()
    await expect.poll(async () => (await askBase()).tool).toBe('compose')
    const base = await askBase()
    const image = decodePng(Buffer.from(base.preview!.split(',')[1], 'base64'))
    await writeFile(drawnPng, encodePng(image))
    await expect(state(page)).toHaveText('검사 못 함 · 결과 받기 전', { timeout: 90_000 })
    await expect(page.getByRole('img', { name: '검사 전 AI 결과' })).toBeVisible()
    const checkFailed = page.getByRole('alert').filter({ hasText: '검사 못 함' })
    for (const name of ['다시 검사', '결과 버리기', '다시 요청', '앱이 만든 모양으로 계속']) await expect(checkFailed.getByRole('button', { name })).toBeVisible()
    await expect(next(page)).toHaveText('다시 검사')
    // Inject one bad pixel into the checker input to exercise its blocked-piece repair.
    // Both the preview and the repair inspect the original candidate. The repaired candidate is checked as-is.
    // Native AI output itself rejects alpha changes before it gets to this screen.
    const askPath = join(asset.dir, EDGE_ASK_FILE)
    const { asked } = JSON.parse(await readFile(askPath, 'utf8')) as TileEdgeAskFile
    const inputs = [choiceRef(upper), choiceRef(lower)]
    const { band, image: bad } = (await composedIsland(root, settings, inputs, undefined, asked!.edge, undefined, true))!
    const hole = band.findIndex((allowed, i) => allowed !== 0 && bad.data[i * 4 + 3] === 255)
    expect(hole).toBeGreaterThanOrEqual(0)
    bad.data[hole * 4 + 3] = 0
    const badPng = join(pictures, 'one-hole.png')
    await writeFile(badPng, encodePng(bad))
    const inject = join(pictures, 'one-hole.sh')
    const injections = join(pictures, 'one-hole-injections')
    await writeFile(injections, '0\n')
    await writeFile(inject, `#!/bin/sh
if [ "$3" = "--edge-check" ] && cmp -s "${drawnPng}" "$4/input.png"; then
  read count < "${injections}"
  if [ "$count" -lt 2 ]; then
    cp "${badPng}" "$4/input.png"
    echo "$((count + 1))" > "${injections}"
  fi
fi
if [ "$#" -eq 3 ]; then sleep 1; fi
exec "${python}" "$@"
`)
    await chmod(inject, 0o755)
    await useSettings(inject)
    await checkFailed.getByRole('button', { name: '다시 검사' }).click()
    await expect(state(page)).toHaveText('검사 막힘 · 1조각', { timeout: 60_000 })

    // ── 막힌 조각만 다시 요청이 실패: 앞 결과(막힘)는 그대로, 실패와 길은 따로 ──
    const wrongSize = join(pictures, 'edge-ai-wrong-aspect.png')
    await writeFile(wrongSize, encodePng(blankImage(64, 32)))
    await fake.setPlan({ designFile: wrongSize })
    await next(page).click()
    const blocked = page.getByRole('dialog', { name: '막힌 조각' })
    await blocked.getByRole('button', { name: '막힌 조각만 다시 요청' }).click()
    const retry = page.getByRole('alert').filter({ hasText: '다시 요청 실패' })
    const sizeError = '경계 시안의 격자 크기가 다릅니다.'
    await expect(retry).toContainText(sizeError, { timeout: 60_000 })
    await expect(retry).toContainText('앞 결과는 그대로')
    await expect(state(page)).toHaveText('검사 막힘 · 1조각')
    await expect(retry.getByRole('button', { name: '앱이 만든 모양으로 계속' })).toBeVisible()
    await retry.getByRole('button', { name: '오류 자세히' }).click()
    const errorDialog = page.locator('dialog.err-dialog')
    await errorDialog.getByRole('button', { name: /원문 펼치기/ }).click()
    await expect(errorDialog.getByRole('region', { name: '선택한 발생' })).toContainText(sizeError)
    await errorDialog.getByRole('button', { name: '닫기' }).click()
    await retry.getByRole('button', { name: '앞 결과 보기' }).click()
    await expect(retry).toHaveCount(0)

    // ── 채우고 받기: 받는 중에 탭을 옮겼다 와도 「받는 중」, 끝나면 받은 정리 그림 ──
    await next(page).click()
    await blocked.getByRole('button', { name: /^어긋난 \d+픽셀을 모양대로 채우기$/ }).click()
    await expect(state(page)).toHaveText('결과 · 받기 전', { timeout: 60_000 })
    await next(page).click()
    await openStage(page, '경계 모양')
    await openStage(page, '16조각')
    await expect(state(page)).toHaveText('받는 중 · 디자인 → 픽셀 → 정리')
    await expect(page.getByRole('button', { name: '이어서 하기' })).toHaveCount(0)
    await expect(state(page)).toHaveText('받음', { timeout: 120_000 })
    await expect(page.locator('.ep-right')).toContainText('정리에서 확정한 그림')
    for (const stageId of ['02-pixel', '03-clean']) expect(await new StageStore(asset, stageId).latestVersion()).not.toBeNull()
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})

// 2차 리뷰: 받기 by the app's runner leaves 02 · 03 run records with their result.json, and the app closed in each step
// goes on from it (이어서 하기). Python is slowed by a wrapper so the quit lands in 픽셀 and in 정리; 디자인 확정 has no
// run to catch, so its stop is the one the app leaves (the step, no reason).
test('W83 E2fix2: 받기 실행 기록 · result.json, 단계마다 앱을 껐다 켜서 이어서 하기', async () => {
  test.skip(!python, '검사와 받기에 Python이 필요합니다')
  test.setTimeout(600_000)
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('16조각 이어서')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const { root } = fixture.library
    const upper = await material(root, '모래', 'upper', texture([0xff, 0xce, 0x73], 3))
    const lower = await material(root, '풀밭', 'lower', texture([0x43, 0x85, 0x75], 7))
    const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16,
      upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'asset', assetId: lower.assetId } }
    const { asset } = await createKindAsset({ root, name: '모래길', request: '모래길', gameId: null, assetInputs: [upper, lower], nativeTiles: true,
      settings: { kind: 'tileset', tileset: settings } })
    const target = { root, assetId: asset.meta.assetId }
    await readStage({ ...target, stageId: '01-design' })
    const { base } = await askEdge(target, 2, '가장자리에 풀')
    await takeAppShape(target)
    const askFile = join(asset.dir, EDGE_ASK_FILE)
    const accepted = async () => (JSON.parse(await readFile(askFile, 'utf8')) as { accepted: { candidateId: string; stopped: { step: string; reason: string } | null } | null }).accepted

    const slow = join(dirname(fixture.userData), 'slow-python.sh')
    await writeFile(slow, `#!/bin/sh\nsleep 3\nexec "${python}" "$@"\n`)
    await chmod(slow, 0o755)
    await mkdir(fixture.userData, { recursive: true })
    await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ agyDraw: false, defaultTool: 'codex', pythonPath: slow }))
    const launch = async () => {
      app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, QUIET_WINDOW: '1' } })
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.getByRole('button', { name: '모래길', exact: true }).click()
      await expect(page.locator('.ws-tabs .ws-tab-name').filter({ hasText: '16조각' })).toBeVisible()
      await openStage(page, '16조각')
      return page
    }
    const state = (p: Page) => p.locator('.ws-state')
    const next = (p: Page) => p.locator('button.ws-next')

    // ── 디자인 확정: the stop the app leaves when closed in it ──
    const file = JSON.parse(await readFile(askFile, 'utf8'))
    await writeFile(askFile, JSON.stringify({ ...file, accepted: { edge: file.asked.edge, candidateId: base, stopped: { step: 'design', reason: '' } } }))
    let page = await launch()
    await expect(state(page)).toHaveText('받기 멈춤 · 디자인 확정', { timeout: 60_000 })
    await expect(page.getByRole('alert').filter({ hasText: '받기 멈춤' })).toContainText('앱이 닫혀 끝나지 않았습니다')

    // ── 픽셀, then 정리: 이어서 하기, and the app closed while the step runs ──
    for (const step of ['pixel', 'clean'] as const) {
      await expect(next(page)).toHaveText('이어서 하기')
      await next(page).click()
      await expect.poll(async () => (await accepted())?.stopped?.step, { timeout: 120_000, intervals: [100] }).toBe(step)
      await app!.close()
      app = undefined
      expect((await accepted())!.stopped!.step).toBe(step)
      page = await launch()
      await expect(state(page)).toHaveText(`받기 멈춤 · ${step === 'pixel' ? '픽셀' : '정리'}`, { timeout: 60_000 })
    }
    await next(page).click()
    // Received: the screen still open goes on to 손질.
    await expect(currentStage(page)).toHaveText('손질', { timeout: 180_000 })
    expect(await accepted()).toMatchObject({ candidateId: base, stopped: null })

    // ── The runner's records: the 02 and 03 runs 받기 took, each with its result.json ──
    const runs = join(asset.dir, 'runs')
    const records = await Promise.all((await readdir(runs)).map(async (runId) => ({ runId,
      view: (JSON.parse(await readFile(join(runs, runId, 'run.json'), 'utf8')) as { view: { target: { stageId: string }; state: string; decision: string | null } }).view })))
    for (const stageId of ['02-pixel', '03-clean']) {
      const taken = records.filter(({ view }) => view.target.stageId === stageId && view.state === 'done' && view.decision === 'accepted')
      expect(taken, stageId).toHaveLength(1)
      expect(await exists(join(runs, taken[0].runId, 'work', 'result.json')), `${stageId} result.json`).toBe(true)
      expect((await new StageStore<PixelDocument>(asset, stageId).latestVersion())!.runId, `${stageId} 확정 판의 실행`).toBe(taken[0].runId)
    }
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
