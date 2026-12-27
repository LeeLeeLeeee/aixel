// W84 써 보기 고침 · aixel 덮개 흐름 (가): 「말로 설명」 위 재질 + 빈 곳은 재질부터 만들고(디자인 시안 실행 없이 덮개를
// 그리지 않음), 재질 마무리를 확정하면 「AI 타일 만들기」로 AI 타일에 들어감(옛 계획의 「덮개 타일셋 만들기」도) ·
// 옛 덮개의 마무리 「결과 확인」은 조각 시트를 체커 위에.
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import type { GameProfile } from '../../src/core/profile'
import { listAssetIds } from '../../src/core/library'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createKindAsset, readCoverPlan, readTileRequest } from '../../src/core/stages/kinds'
import { choiceRef, readAssetInputs } from '../../src/core/stages/assetInputs'
import { pixelDocument } from '../../src/core/stages/pictures'
import { appendDesignCandidates, openStage as readStage } from '../../src/core/stages'
import { readEdgeAsk } from '../../src/core/stages/edgePieces'
import { saveEdgeShape } from '../../src/core/kinds/tileEdgeShape'
import { TEST_MAP_FILE } from '../../src/core/kinds/tileTestMap'
import { EDGE_ASK_FILE } from '../../src/shared/tileEdgeAsk'
import { EDGE_SIDE_DEFAULTS } from '../../src/shared/tileEdgeShape'
import { emptyTestMap } from '../../src/shared/tileTestMap'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import { MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, type TilesetSettings, type TileView } from '../../src/shared/tileKinds'
import type { RunStartRequest } from '../../src/shared/runs'
import { frameFaults } from './frameFaults'
import { openNewAsset, openPart, pickIn, pickTool } from './newAsset'
import { saveEdgeReceived, saveEdgeResult } from './savedEdgePieces'
import { prepareFakeAi, prepareTaskFixture } from './taskFixture'
import { lnFixture } from './w74LnFixture'
import { currentStage, openStage } from './w82Tabs'
import { requirePrereqs } from './prereqs'

requirePrereqs('python')

const shots = process.env.AIXEL_E2E_SHOTS
const python = process.env.AIXEL_TEST_PYTHON

async function shot(page: Page, name: string): Promise<void> {
  if (!shots) return
  await mkdir(shots, { recursive: true })
  await page.screenshot({ path: join(shots, `${name}.png`) })
}

function texture(base: [number, number, number], seed: number, size = 16): Buffer {
  const image = blankImage(size, size)
  let state = seed
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    state = (state * 1103515245 + 12345) % 2147483648
    const k = state % 3 === 0 ? 24 : state % 3 === 1 ? -16 : 0
    setPixel(image, x, y, `#${base.map((c) => Math.max(0, Math.min(255, c + k)).toString(16).padStart(2, '0')).join('')}`)
  }
  return encodePng(image)
}

/** One colour with a few lighter dots: no dark lines, so no cell of it is protected as grout (mortar) at 마무리. */
function flat(base: [number, number, number], size = 16): Buffer {
  const image = blankImage(size, size)
  const hex = (k: number) => `#${base.map((c) => Math.max(0, Math.min(255, c + k)).toString(16).padStart(2, '0')).join('')}`
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) setPixel(image, x, y, hex((x * 7 + y * 3) % 11 === 0 ? 40 : 0))
  return encodePng(image)
}

/** Confirms `png` as `asset`'s `stageId` (the material's own runs before it are not what this test is about). */
async function draftMaterial(asset: AssetHandle, png: Buffer, stageId = MATERIAL_FINISH_STAGE): Promise<StageStore<PixelDocument>> {
  const image = decodePng(png)
  const colours = new Set<string>()
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) { const c = pixelAt(image, x, y); if (c) colours.add(c) }
  const doc = pixelDocument(image.width, image.height, [...colours], await asset.blobs.put(encodePng(image), 'png'))
  if (stageId === MATERIAL_FINISH_STAGE) doc.finish = { kind: 'material', route: 'drafts', swatch: null }
  const stage = new StageStore<PixelDocument>(asset, stageId)
  await stage.createDraft(doc, 'human')
  return stage
}

/** Confirms `asset`'s 05 마무리 with `png`. */
async function confirmMaterial(asset: AssetHandle, png: Buffer): Promise<AssetInputChoice> {
  const { assetId } = asset.meta
  const version = await (await draftMaterial(asset, png)).commitVersion('human')
  return { slot: 'upper', assetId, version: { assetId, stageId: '05-material', version: version.version, hash: version.documentHash } }
}

const CASES: { view: TileView; label: string; words: string; request: string }[] = [
  { view: 'top-down', label: '탑다운', words: '푸른 물', request: '물결 가장자리, 바깥은 투명' },
  { view: 'side', label: '옆모습', words: '흰 구름', request: '뭉게구름 가장자리' }
]
/** W84 rfcover: the cover flow in quarter view too. */
const FLOW_CASES = [...CASES, { view: 'quarter' as const, label: '쿼터뷰', words: '초록 풀', request: '풀밭 가장자리' }]

test('라이브러리와 새 에셋의 재질 목록은 합성 PNG를 쓰거나 기존 파일 시각을 바꾸지 않는다', async () => {
  const fixture = await lnFixture('재질 목록 읽기')
  const { root } = fixture.library
  try {
    const materials: AssetHandle[] = []
    for (const { view, words } of FLOW_CASES) {
      const { asset } = await createKindAsset({ root, name: words, request: words, gameId: null,
        settings: { kind: 'material', material: { tileSize: 16, view, repeat: 'both', variants: 1 } } })
      const stage = await draftMaterial(asset, flat([80, 120, 192]))
      // 한 재질은 합성 PNG가 원본과 같고, 다른 두 개는 한 칸 옮겨 원본과 다르다.
      if (view !== 'side') {
        const draft = await stage.readDraft()
        const doc = structuredClone(draft.document)
        const layer = doc.layers[0]
        if (!('cels' in layer)) throw new Error('픽셀 레이어가 필요합니다.')
        layer.cels.f1.x = 1
        await stage.replaceDraft(doc, 'human', { inputs: [], startedFrom: null }, draft)
      }
      await stage.commitVersion('human')
      materials.push(asset)
    }
    const files = () => Promise.all(materials.map(async ({ blobs }) => Promise.all(
      (await readdir(blobs.dir)).sort().map(async (name) => ({ name, mtime: (await stat(join(blobs.dir, name))).mtimeMs }))
    )))
    const before = await files()
    await fixture.run(async (page) => {
      await expect(page.locator('.lib-main')).toBeVisible()
      const listed = await page.evaluate((root) => window.aixelStageSetup.listAssetOutputs(root), root)
      expect(listed.ok && listed.outputs.filter(({ output }) => output?.shape === 'picture')).toHaveLength(3)
      expect.soft(await files()).toEqual(before)
      await openNewAsset(page)
      const form = page.locator('.new-screen')
      await form.getByRole('button', { name: '타일셋', exact: true }).click()
      await openPart(page, 'tile')
      await form.locator('.new-stage-panel').getByRole('button', { name: /16px$/ }).click()
      await openPart(page, 'upper')
      const upper = form.getByRole('combobox', { name: '위 재질', exact: true })
      for (const { words } of FLOW_CASES) await expect(upper).toContainText(words)
      expect(await files()).toEqual(before)
    })
  } finally {
    await fixture.dispose()
  }
})

for (const mode of ['두 AI의 응답', '자동 선택', '다시 눌러 직접 선택'] as const) test(`재질 시안 · ${mode} 뒤 두 장이 되면 직접 고른 것만 남긴다`, async () => {
  const fixture = await lnFixture('AI 둘의 재질 시안')
  try {
    const { dir, ai, library: { root } } = fixture
    await fixture.settings({ defaultTool: 'codex', pythonPath: python })
    const { asset } = await createKindAsset({ root, name: '갈색 흙바닥', request: '갈색 흙바닥', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'side', repeat: 'both', variants: 1 } } })
    const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
    const first = texture([170, 120, 78], 4), second = texture([220, 160, 100], 5)
    const release = join(dir, 'release')
    const manual = mode === '다시 눌러 직접 선택'
    if (mode === '두 AI의 응답') {
      // 재질은 Codex와 Claude만 그릴 수 있다. Codex를 기다리는 동안 Claude가 먼저 한 장을 보낸다.
      await writeFile(join(dir, 'soil.png'), first)
      await writeFile(join(dir, 'sand.png'), second)
      await ai.setPlan({ savedOriginal: join(dir, 'sand.png'), codexEvents: [{ waitForFile: release, event: { type: 'turn.completed' } }] })
      await writeFile(join(dir, 'bin', 'claude'), `#!/bin/sh
cp "${dir}/soil.png" out/candidate-1.png
echo '{"type":"result","subtype":"success","result":"ok","is_error":false}'
`)
    } else {
      await appendDesignCandidates(target, [{ bytes: first, tool: 'claude' }])
    }
    await fixture.run(async (page) => {
      await page.getByRole('button', { name: '갈색 흙바닥', exact: true }).first().click()
      const choices = page.locator('.tw-list-item')
      if (mode !== '두 AI의 응답') {
        await expect(choices.first()).toHaveAttribute('aria-pressed', 'true')
        expect((await readStage(target)).design?.autoPicked).toBe(true)
        if (manual) await choices.first().click()
        await expect.poll(async () => !!(await readStage(target)).design?.autoPicked).toBe(!manual)
        return
      }
      for (const tool of ['codex', 'claude'] as const) {
        const run = await page.evaluate((request) => window.aixelRuns.startRun(request), {
          target, task: { kind: 'stage', design: { count: 1 } }, seenDraftHash: null,
          worker: { type: 'cli', choice: { tool, account: null, model: null, effort: null } }
        } satisfies RunStartRequest)
        if (!run.ok) throw new Error(run.error)
      }
      await expect(choices).toHaveCount(1, { timeout: 15_000 })
      await expect(choices.first()).toHaveAttribute('aria-pressed', 'false')
      await shot(page, '6-dual-after-1')
      await writeFile(release, '')
      await expect(choices).toHaveCount(2, { timeout: 15_000 })
      await expect(choices.first()).toHaveAttribute('aria-pressed', 'false')
      await expect(choices.last()).toHaveAttribute('aria-pressed', 'false')
      await shot(page, '6-dual-after-2')
    })
    if (mode !== '두 AI의 응답') await appendDesignCandidates(target, [{ bytes: second, tool: 'codex' }])
    const { design } = await readStage(target)
    expect(design?.candidates).toHaveLength(2)
    expect(design?.pickedId).toBe(manual ? design?.candidates[0].id : null)
  } finally { await fixture.dispose() }
})

for (const count of [1, 2]) test(`재질 시안 ${count}장 · 첫 계산은 작업본에 받고 각 판은 직접 확정한다`, async () => {
  const fixture = await lnFixture('재질에서 AI 타일로')
  try {
    await fixture.settings({ defaultTool: 'codex', pythonPath: python })
    const files = [join(fixture.dir, 'soil.png'), join(fixture.dir, 'sand.png')]
    await writeFile(files[0], texture([170, 120, 78], 4))
    await writeFile(files[1], texture([220, 160, 100], 5))
    await fixture.ai.setPlan({ designFiles: files.slice(0, count) })
    await fixture.run(async (page) => {
      await openNewAsset(page)
      const form = page.locator('.new-screen')
      await form.getByRole('button', { name: '타일셋', exact: true }).click()
      await pickIn(page, 'lower', '빈 곳')
      await openPart(page, 'upper')
      await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption('')
      await form.getByLabel('만들 재질 설명').fill('갈색 흙바닥')
      await form.locator('#new-request').fill('새싹이 자라는 갈색 흙바닥')
      await form.getByLabel('시안 수', { exact: true }).selectOption(String(count))
      await form.getByRole('button', { name: /^재질부터 만들기/ }).click()
      const choices = page.locator('.tw-list-item')
      const next = page.locator('.ws-next')
      await expect(choices).toHaveCount(count, { timeout: 30_000 })
      if (count === 2) {
        await expect(choices.first()).toHaveAttribute('aria-pressed', 'false')
        await choices.last().click()
      }
      await expect(next).toHaveText(count === 1 ? '시안 1로 확정' : '시안 2로 확정')
      // A short-lived 실행 → 실행 취소 between two assertions is still clickable.
      const commands = await page.evaluateHandle(() => {
        const seen = new Set<string>()
        const observer = new MutationObserver(() => {
          const action = document.querySelector<HTMLButtonElement>('.ws-next')
          if (action?.dataset.command) seen.add(action.dataset.command + (action.disabled ? ':disabled' : ''))
        })
        observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['disabled', 'data-command'] })
        return { seen, observer }
      })
      await next.click()
      for (const label of ['픽셀', '정리', '손질', '마무리']) {
        await expect(currentStage(page)).toHaveText(label)
        await expect(next).toHaveText(label === '마무리' ? '1판 확정 · AI 타일로' : '1판으로 확정', { timeout: 30_000 })
        if (label === '마무리') {
          const seen = await commands.evaluate(({ seen, observer }) => {
            observer.disconnect()
            return [...seen]
          })
          expect(seen.filter(id => /^(run|cancel|accept|progress)(:|$)/.test(id))).toEqual(['progress:disabled'])
        }
        if (label === '마무리' && count === 2) {
          await openStage(page, '손질')
          await expect(currentStage(page)).toHaveText('손질')
          await expect(next).toHaveText('다음 단계로')
          await openStage(page, '마무리')
          await expect(next).toHaveText('1판으로 확정')
          await openStage(page, '손질')
          const repeat = page.getByLabel('재질 3×3 반복')
          const box = (await repeat.boundingBox())!
          await page.getByRole('button', { name: '#cc9054', exact: true }).click()
          for (const offset of [3, 10, 17, 24]) {
            await repeat.click({ position: { x: box.width / 2 + offset, y: box.height / 2 + 3 } })
          }
          await expect(next).toHaveText('2판으로 확정')
          await expect(next).toBeEnabled()
          await next.click()
          await expect(currentStage(page)).toHaveText('손질')
          await expect(next).toHaveText('다음 단계로')
          expect(await fixture.calls()).toHaveLength(1)
          return
        }
        await next.click()
      }
      await expect(currentStage(page)).toHaveText('AI 타일')
      await expect(next).toHaveText('타일 한 벌 그리기')
      expect(await fixture.calls()).toHaveLength(1)
      await next.click()
      await expect.poll(async () => (await fixture.calls()).length).toBe(2)
    })
  } finally { await fixture.dispose() }
})

test('재질을 확정하는 사이 라이브러리로 나가면 다음 단계로 끌려오지 않는다', async () => {
  const fixture = await lnFixture('확정 중 나가기')
  try {
    await fixture.settings({ defaultTool: 'codex', pythonPath: python })
    const file = join(fixture.dir, 'soil.png')
    await writeFile(file, texture([170, 120, 78], 4))
    await fixture.ai.setPlan({ designFiles: [file] })
    await fixture.run(async (page, app) => {
      await openNewAsset(page)
      const form = page.locator('.new-screen')
      await form.getByRole('button', { name: '타일셋', exact: true }).click()
      await pickIn(page, 'lower', '빈 곳')
      await openPart(page, 'upper')
      await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption('')
      await form.getByLabel('만들 재질 설명').fill('갈색 흙바닥')
      await form.locator('#new-request').fill('새싹이 자라는 갈색 흙바닥')
      await form.getByLabel('시안 수', { exact: true }).selectOption('1')
      await form.getByRole('button', { name: /^재질부터 만들기/ }).click()
      const next = page.locator('.ws-next')
      await expect(next).toHaveText('시안 1로 확정', { timeout: 30_000 })
      // The confirmation answers only after the person has left.
      await app.evaluate(({ ipcMain }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => Promise<unknown>> })._invokeHandlers
        const confirm = handlers.get('stages:confirm')!
        handlers.set('stages:confirm', async (...args) => {
          const reply = await confirm(...args)
          await new Promise((done) => setTimeout(done, 1_000))
          return reply
        })
      })
      await next.click()
      await page.getByRole('button', { name: '라이브러리', exact: true }).click()
      await expect(page.locator('.lib-main')).toBeVisible()
      await page.waitForTimeout(1_500)
      await expect(page.locator('.lib-main')).toBeVisible()
      expect(await fixture.calls()).toHaveLength(1)
    })
  } finally { await fixture.dispose() }
})

test('W84 덮개 (가): 말로 설명 + 빈 곳 → 재질부터 → 마무리 확정 → 「AI 타일 만들기」 → AI 타일 · 옛 계획의 「덮개 타일셋 만들기」도 AI 타일', async () => {
  test.setTimeout(360_000)
  const fixture = await lnFixture('말로 설명 덮개')
  let moved: typeof fixture | undefined
  const { root } = fixture.library
  await fixture.settings({ defaultTool: 'codex', pythonPath: python })
  const candidate = join(fixture.dir, 'candidate.png')
  await writeFile(candidate, texture([0x40, 0x80, 0xd0], 5))
  await fixture.ai.setPlan({ designFiles: [candidate, candidate, candidate] })
  try {
    // ── 새 에셋: 타일셋 · 16장 · 아래쪽 빈 곳 · 위 재질 말로 설명 → 「재질부터 만들기」 ──
    await fixture.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      for (const [i, { view, words, request }] of FLOW_CASES.entries()) {
        if (i) await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
        await openNewAsset(page)
        const form = page.locator('.new-screen')
        await form.getByRole('button', { name: '타일셋', exact: true }).click()
        await openPart(page, 'tile')
        await form.locator('.new-stage-panel').getByRole('button', { name: /16px$/ }).click()
        // W84 rfcover: 47장 picked over 재질, then 「빈 곳」: the cover is 16장 drawn as AI 타일, so there is no 조각 판.
        await pickIn(page, 'lower', '재질')
        await pickIn(page, 'layout', '47장 · 여덟 이웃')
        await openPart(page, 'view')
        await form.locator('.new-stage-panel').getByRole('button', { name: new RegExp(`^${FLOW_CASES[i].label}`) }).click()
        await pickIn(page, 'lower', '빈 곳')
        await expect(page.locator('.new-stage [data-s="layout"]')).toHaveCount(0)
        await shot(page, `cover-layout-${view}`)
        await openPart(page, 'upper')
        await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption('')
        await form.getByLabel('만들 재질 설명').fill(words)
        await form.locator('#new-request').fill(request)
        await openPart(page, 'lower')
        await expect(form).toContainText('말로 설명한 위 재질 · 재질부터 만들고 확정 뒤 AI 타일')
        await pickTool(page, 'codex')
        const make = form.getByRole('button', { name: /^재질부터 만들기/ })
        await expect(make).toHaveText('재질부터 만들기 · Codex')
        await expect(form).toContainText('재질부터 만들기 · 확정 뒤 AI 타일')
        await shot(page, `cover-form-${view}`)
        await make.click()
        // The material's design run (Codex) — no tileset yet, so no 16조각 design run fills the 빈 곳.
        await expect(page.locator('.ws-tabs .ws-tab-name').first()).toBeVisible()
        await expect.poll(async () => (await fixture.calls()).length, { timeout: 30_000 }).toBe(i + 1)
        const ids = await listAssetIds(fixture.library)
        const assets = await Promise.all(ids.map(id => openAsset(fixture.library, id)))
        const created = assets.find(asset => asset.meta.name === words)!
        await expect.poll(async () => (await readStage({ root, assetId: created.meta.assetId, stageId: '01-design' })).design?.candidates.length ?? 0,
          { timeout: 30_000 }).toBeGreaterThan(0)
        expect(await frameFaults(page)).toEqual([])
      }
    })
    const assets = await Promise.all((await listAssetIds(fixture.library)).map((id) => openAsset(fixture.library, id)))
    const requests = await Promise.all(assets.map(async (asset) => ({ asset, request: await readTileRequest(asset) })))
    // Three materials, no tileset: each of the cover's words, its view and the tile size.
    expect(requests.map(({ request }) => request?.settings.kind)).toEqual(['material', 'material', 'material'])
    for (const { view, words } of FLOW_CASES) {
      const made = requests.find(({ request }) => request?.request === words)!
      expect(made.request!.settings).toEqual({ kind: 'material', material: { tileSize: 16, view, repeat: 'both', variants: 1 } })
      await expect.poll(async () => (await readStage({ root, assetId: made.asset.meta.assetId, stageId: '01-design' })).design?.candidates.length ?? 0,
        { timeout: 30_000 }).toBeGreaterThan(0)
      // 손질 confirmed; its 마무리 is run and confirmed on screen below.
      await (await draftMaterial(made.asset, flat(view === 'side' ? [0xb0, 0xb0, 0xc8] : [0x40, 0x80, 0xd0]), '04-touch')).commitVersion('human')
    }

    // 옆뷰의 계획은 AI 타일이 생기기 전에 저장한 것(갈 길을 적지 않음)으로 바꾼다.
    const old = requests.find(({ request }) => request?.request === '흰 구름')!.asset
    const planFile = join(old.dir, 'cover-plan.json')
    const saved = JSON.parse(await readFile(planFile, 'utf8')) as { plan: { journey?: string } }
    expect(saved.plan.journey).toBe('ai-tile')
    delete saved.plan.journey
    await writeFile(planFile, JSON.stringify(saved))

    // 미확정 계획은 라이브러리와 함께 다른 위치와 앱 데이터 폴더로 옮겨 간다.
    moved = await lnFixture('옮긴 덮개', root)
    await moved.settings({ defaultTool: 'codex', pythonPath: python })
    const copy = moved
    // ── 재질 마무리를 화면에서 확정 → 확정 뒤 작업본을 고쳐 확정이 풀림 → 2판으로 다시 확정 → 「AI 타일 만들기」 →
    //    덮개의 AI 타일 ──
    await copy.run(async (page) => {
      await page.setViewportSize({ width: 1280, height: 720 })
      for (const [i, { view, words }] of FLOW_CASES.entries()) {
        if (i) await page.getByRole('button', { name: '라이브러리', exact: true }).first().click()
        await page.getByRole('button', { name: words, exact: true }).click()
        await expect(page.locator('.ws-tabs .ws-tab-name').first()).toBeVisible()
        await shot(page, `cover-material-open-${view}`)
        await openStage(page, '마무리')
        const next = page.locator('button.ws-next')
        const state = page.locator('.ws-state')
        const makeCover = view === 'side' ? '덮개 타일셋 만들기' : 'AI 타일 만들기'
        const waiting = view === 'side' ? '빈 곳 덮개 대기' : '재질 마무리를 확정하면 AI 타일을 만듭니다.'
        await expect(next).toHaveText('실행')
        await next.click()
        await expect(state).toHaveText('결과 확인', { timeout: 60_000 })
        await next.click()
        await expect(next).toHaveText('1판으로 확정', { timeout: 30_000 })
        await expect(next).toBeEnabled({ timeout: 30_000 })
        await next.click()
        await expect(next).toHaveText(makeCover)
        // The confirmed 1판 is changed on screen (one pixel painted in the dots' colour): no cover from it until the
        // app has checked the changed work copy (on its own, as after any edit) and it is confirmed again.
        const repeat = page.getByLabel('재질 3×3 반복')
        const box = (await repeat.boundingBox())!
        await page.getByRole('button', { name: view === 'side' ? '#d8d8f0' : '#68a8f8', exact: true }).click()
        for (const offset of [3, 10, 17, 24]) {
          await repeat.click({ position: { x: box.width / 2 + offset, y: box.height / 2 + 3 } })
        }
        await expect(next).toHaveText('2판으로 확정')
        await expect(page.locator('.ws-note')).toContainText(view === 'side' ? '빈 곳 덮개 대기 · 마무리 확정 뒤 덮개 타일셋' : waiting)
        await expect(next).toBeEnabled({ timeout: 60_000 })
        await expect(page.getByRole('button', { name: /^오류/ })).toHaveCount(0)
        await next.click()
        await expect(next).toHaveText(makeCover)
        await expect(page.locator('.ws-note')).toContainText(waiting)
        await shot(page, `cover-material-${view}`)
        await next.click()
        await expect(currentStage(page)).toHaveText('AI 타일', { timeout: 30_000 })
        await expect(page.getByRole('button', { name: '타일 한 벌 그리기', exact: true })).toBeVisible()
        await shot(page, `cover-tiles-${view}`)
        // No run failed on the way (the 마무리 run and the check after the change included).
        await expect(page.getByRole('button', { name: /^오류/ })).toHaveCount(0)
      }
    })
    // The covers: the confirmed material over 「빈 곳」, named and asked as typed; the plans are used up.
    const after = await Promise.all((await listAssetIds(copy.library)).map(async (id) => {
      const asset = await openAsset(copy.library, id)
      return { asset, request: await readTileRequest(asset) }
    }))
    const covers = after.filter(({ request }) => request?.settings.kind === 'tileset')
    expect(covers).toHaveLength(3)
    for (const { view, words, request } of FLOW_CASES) {
      const material = after.find(({ request: r }) => r?.request === words)!
      const made = covers.find(({ request: r }) => r?.request === request)!
      expect(made.asset.meta.nativeTiles).toBe(true)
      expect(made.request!.settings).toEqual({ kind: 'tileset', tileset: {
        tileSize: 16, view, layout: 16, upper: { source: 'asset', assetId: material.asset.meta.assetId }, lower: { source: 'empty' } } })
      // The cover takes the material's newest confirmed 마무리: 2판, not the 1판 confirmed before the change.
      const materialId = material.asset.meta.assetId
      expect(await readCoverPlan(material.asset)).toBeUndefined()
      expect((await readCoverPlan(await openAsset(fixture.library, materialId)))?.request).toBe(request)
      const latest = await new StageStore<PixelDocument>(material.asset, MATERIAL_FINISH_STAGE).latestVersion()
      expect(latest?.version).toBe(2)
      expect(await readAssetInputs(made.asset)).toEqual([{ slot: 'upper', assetId: materialId, name: words,
        version: { assetId: materialId, stageId: MATERIAL_FINISH_STAGE, version: 2, hash: latest!.documentHash } }])
      // 물 · 구름 end in a final consonant: 「…과 빈 곳 16장」 (joinedTilesetWords).
      expect(made.asset.meta.name).toBe(`${words}과 빈 곳 16장`)
    }
    expect(await copy.calls()).toHaveLength(0)
    // Only the three material design runs called the AI.
    expect((await fixture.calls()).length).toBe(3)
  } finally {
    await moved?.dispose()
    await fixture.dispose()
  }
})

for (const { view, label } of CASES) {
  test(`W84 옛 덮개 마무리 「결과 확인」 · ${label}: 첫 조각이 투명해도 조각 시트를 체커 위에`, async () => {
    test.skip(!python, '검사와 받기에 Python이 필요합니다')
    test.setTimeout(360_000)
    registerBuiltinMethods()
    const fixture = await prepareTaskFixture(`덮개 결과 확인 ${view}`)
    let app: ElectronApplication | undefined
    try {
      const { root } = fixture.library
      const { asset: materialAsset } = await createKindAsset({ root, name: '모래', request: '모래', gameId: null,
        settings: { kind: 'material', material: { tileSize: 16, view, repeat: 'both', variants: 1 } } })
      const upper = await confirmMaterial(materialAsset, texture([0xff, 0xce, 0x73], 3))
      const settings: TilesetSettings = { tileSize: 16, view, layout: 16, upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'empty' } }
      const { asset } = await createKindAsset({ root, name: '모래 덮개', request: '모래 덮개', gameId: null, assetInputs: [upper],
        settings: { kind: 'tileset', tileset: settings } })
      const map = emptyTestMap()
      const cells = map.cells.split('')
      for (let x = 2; x < 14; x++) for (let y = 3; y < 7; y++) cells[y * 16 + x] = '1'
      await writeFile(join(asset.dir, TEST_MAP_FILE), JSON.stringify({ ...map, cells: cells.join('') }))
      const target = { root, assetId: asset.meta.assetId, stageId: '01-design' }
      // A cover from before AI 타일: its 16조각 were asked for and received then, its 손질 is confirmed.
      const saved = await saveEdgeResult(asset, settings, [choiceRef(upper)], '모래 덮개')
      if (view === 'side') expect(saved.edge.values.side).toEqual(EDGE_SIDE_DEFAULTS)
      await saveEdgeReceived(asset, settings, saved, ['02-pixel', '03-clean', '04-touch'])
      const pictures = dirname(fixture.userData)
      const fake = await prepareFakeAi(pictures)
      await mkdir(fixture.userData, { recursive: true })
      await writeFile(join(fixture.userData, 'stage-settings.json'), JSON.stringify({ agyDraw: false, defaultTool: 'codex', pythonPath: python }))
      app = await electron.launch({ ...fixture.launch, env: { ...fixture.launch.env, ...fake.env, QUIET_WINDOW: '1' } })
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.getByRole('button', { name: '모래 덮개', exact: true }).click()
      await expect(page.locator('.ws-tabs .ws-tab-name').filter({ hasText: '16조각' })).toBeVisible()
      const state = page.locator('.ws-state')
      const next = page.locator('button.ws-next')
      await openStage(page, '16조각')
      await expect(state).toHaveText('받음')

      // ── 마무리 실행 → 결과 확인: 조각 16장이 시트로, 체커 위에 (예전: 첫 조각 32×32 한 장 · 빈 화면) ──
      await openStage(page, '마무리')
      await page.getByRole('button', { name: '실행', exact: true }).click()
      await expect(state).toHaveText('결과 확인', { timeout: 120_000 })
      const result = page.getByRole('img', { name: '후보 그림' })
      await expect(result).toHaveClass(/tw-result-sheet/)
      const sheetSeen = () => result.evaluate(async (img: HTMLImageElement) => {
        await img.decode()
        const canvas = document.createElement('canvas')
        canvas.width = img.naturalWidth
        canvas.height = img.naturalHeight
        const ctx = canvas.getContext('2d')!
        ctx.drawImage(img, 0, 0)
        const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
        let opaque = 0
        for (let i = 3; i < data.length; i += 4) if (data[i]) opaque++
        return { width: img.naturalWidth, height: img.naturalHeight, shown: img.getBoundingClientRect().width, opaque, background: getComputedStyle(img).backgroundImage }
      })
      const seen = await sheetSeen()
      expect(seen.width).toBe(64)
      expect(seen.height).toBe(view === 'quarter' ? 32 : 64)
      expect(seen.opaque).toBeGreaterThan(0)
      expect(seen.shown).toBeGreaterThan(seen.width * 2)
      expect(seen.background).toContain('conic-gradient')
      await expect(page.locator('.ws-info')).toContainText('64×64 · ')
      await shot(page, `cover-finish-result-${view}`)
      expect(await frameFaults(page)).toEqual([])

      // ── W84 rfcover: 마무리에서 AI에 다시 요청한 정상 결과(보호 칸 그대로)도 조각 시트 크기 그대로 (예전: 4분의 1) ──
      await next.click()
      await expect(state).not.toHaveText('결과 확인', { timeout: 30_000 })
      // 「칠한 곳만 다시」 on one tile, as the 다시 요청 card sends it (no editor selection, so the result is the whole sheet);
      // the AI changes nothing, so no protected cell is touched.
      await fake.setPlan({ edits: [] })
      const finish = await new StageStore<PixelDocument>(asset, TILESET_FINISH_STAGE).readDraft()
      const tileCut = finish.document.finish?.kind === 'tileset' ? finish.document.finish.tiles[15] : undefined
      if (!tileCut) throw new Error('마무리의 타일 시트가 없습니다.')
      const redo = await page.evaluate((request) => window.aixelRuns.startRun(request), {
        target: { root, assetId: asset.meta.assetId, stageId: TILESET_FINISH_STAGE },
        task: { kind: 'redo', redo: { kind: 'painted', cells: [{ x: 7, y: 7 }, { x: 8, y: 8 }], reason: '가운데 색을 고르게' }, tileCut },
        seenDraftHash: documentHash(finish.document),
        worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: 'medium' } }
      } satisfies RunStartRequest)
      if (!redo.ok) throw new Error(redo.error)
      await expect(state).toHaveText('결과 확인', { timeout: 90_000 })
      await shot(page, `cover-finish-ai-${view}`)
      await expect(result).toHaveClass(/tw-result-sheet/)
      await expect(page.locator('.ws-note')).not.toContainText('보호 칸')
      const ai = await sheetSeen()
      expect(ai.width).toBe(64)
      expect(ai.height).toBe(64)
      expect(ai.opaque).toBeGreaterThan(0)
      expect(ai.shown).toBeCloseTo(seen.shown, 0)
      await expect(page.locator('.ws-info')).toContainText('64×64 · ')
      // The 조각 list beside the result scrolls; its lower items are below the window, not cut off.
      expect((await frameFaults(page)).filter((fault) => !fault.startsWith('창 밖 button.tw-list-item'))).toEqual([])

      if (view === 'side') {
        // Received before 옆면 꾸밈 was kept with the shape: still the received pieces, not 「경계 모양 바뀜」.
        const { file } = (await readEdgeAsk(target))!
        const { side: _side, ...values } = file.accepted!.edge.values
        const accepted = { ...file.accepted!, edge: { ...file.accepted!.edge, values } }
        await saveEdgeShape(root, target.assetId, { schemaVersion: 1, revision: 0, values, brush: {} }, null)
        await writeFile(join(asset.dir, EDGE_ASK_FILE), JSON.stringify({ ...file, accepted, received: { [accepted.candidateId]: accepted.edge } }))
        await openStage(page, '16조각')
        await expect(state).toHaveText('받음')
        await expect(page.locator('.ep-right')).toContainText('정리에서 확정한 그림 · 손질에서 다듬기')
      }
    } finally {
      await app?.close()
      await fixture.dispose()
    }
  })
}

test('두 재질 자동 진행 · 시안은 요청할 때만 받고 마무리 확정으로 다음 재질과 타일셋을 연다', async () => {
  const fixture = await lnFixture('두 재질')
  try {
    await fixture.settings({ defaultTool: 'codex', pythonPath: python })
    const files = [join(fixture.dir, 'wood.png'), join(fixture.dir, 'mint.png')]
    await writeFile(files[0], texture([170, 120, 78], 4))
    await writeFile(files[1], texture([80, 160, 130], 5))
    await fixture.ai.setPlan({ designFiles: [files[0]] })
    await fixture.run(async (page) => {
      await openNewAsset(page)
      const form = page.locator('.new-screen')
      await form.getByRole('button', { name: '타일셋', exact: true }).click()
      await openPart(page, 'upper')
      await form.getByRole('combobox', { name: '위 재질', exact: true }).selectOption('')
      await pickIn(page, 'lower', '재질')
      await form.getByRole('combobox', { name: '아래 재질', exact: true }).selectOption('')
      await form.getByLabel('위 재질 설명').fill('꿀빛 도마')
      await form.getByLabel('아래 재질 설명').fill('청록 조리대')
      await form.getByLabel('시안 수', { exact: true }).selectOption('1')
      await form.getByRole('button', { name: /^재질부터 만들기/ }).click()
      const next = page.locator('.ws-next')
      for (const [i, target] of ['다음 재질로', '두 재질 합치기'].entries()) {
        if (i === 1) {
          await expect(next).toHaveText('시안 받기')
          expect(await fixture.calls()).toHaveLength(1)
          await fixture.ai.setPlan({ designFiles: [files[1]] })
          await shot(page, 'pair-second')
          await next.click()
        }
        await expect(next).toHaveText('시안 1로 확정', { timeout: 30_000 })
        const { args } = (await fixture.calls())[i]
        const dir = args[args.indexOf('-C') + 1]
        expect(JSON.parse(await readFile(join(dir, 'design.json'), 'utf8'))).toMatchObject({ count: 1 })
        expect(await readFile(join(dir, 'prompt.txt'), 'utf8')).toContain(i ? '청록 조리대' : '꿀빛 도마')
        await next.click()
        for (const label of ['픽셀', '정리', '손질', '마무리']) {
          await expect(currentStage(page)).toHaveText(label)
          await expect(next).toHaveText(label === '마무리' ? `1판 확정 · ${target}` : '1판으로 확정', { timeout: 30_000 })
          if (label === '마무리') await shot(page, `pair-finish-${i + 1}`)
          await next.click()
        }
      }
      await expect(currentStage(page)).toHaveText('맵 칠하기')
      expect(await fixture.calls()).toHaveLength(2)
      await shot(page, 'pair-tiles')
    })
  } finally { await fixture.dispose() }
})

test('W282 두 재질을 잇는 동안 칸 크기, 키, 시점과 화풍이 바뀌면 쓰는 항목만 확인한다', async () => {
  const fixture = await lnFixture('W282 새 물길')
  const { root } = fixture.library
  const gameId = 'reed-port'
  const profile: GameProfile = { schemaVersion: 1, gameId, name: '여울길', version: 2, view: 'top', camera: 'top-down',
    tileSize: { width: 16, height: 16 }, referenceHeight: 24, palette: null, style: null, characters: [], items: [] }
  const write = (patch: Partial<typeof profile>) =>
    writeFile(join(root, 'profiles', gameId + '.json'), JSON.stringify({ ...profile, ...patch }))
  try {
    await mkdir(join(root, 'profiles'), { recursive: true })
    await write({})
    const { asset } = await createKindAsset({ root, name: '물가 이끼', request: '푸른 이끼', gameId, profileVersion: 2,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } },
      coverPlan: { name: '이끼와 모래', request: '물가', gameId, profileVersion: 2, tileSize: 16, view: 'top-down',
        layout: 16, journey: 'join-materials', join: { side: 'upper', other: '여울 모래' } } })
    await confirmMaterial(asset, flat([83, 139, 77]))
    await write({ version: 3, tileSize: { width: 32, height: 32 } })
    await fixture.run(async (page) => {
      await page.getByRole('button', { name: '물가 이끼', exact: true }).click()
      await openStage(page, '마무리')
      const next = page.getByRole('button', { name: '다음 재질 만들기' })
      await next.click()
      await expect(page.getByRole('dialog')).toContainText('16×16px → 32×32px')
      await expect(page.getByText('새 값으로 이어 가기')).toHaveCount(0)
      await shot(page, 'steps-size')
      await page.getByRole('button', { name: '닫기', exact: true }).click()
      await write({ version: 4, referenceHeight: 32 })
      await next.click()
      await expect(page.locator('body')).toContainText('여울 모래')
      await expect(currentStage(page)).toHaveText('디자인')
      await shot(page, 'steps-after')
    }, 1280)
    const assets = async () => Promise.all((await listAssetIds(fixture.library)).map(id => openAsset(fixture.library, id)))
    const sand = (await assets()).find(a => a.meta.name === '여울 모래')!
    expect(sand.meta.profile?.version).toBe(4)
    expect((await readCoverPlan(sand))?.profileVersion).toBe(4)
    await confirmMaterial(sand, flat([218, 191, 123]))
    await write({ version: 5, view: 'side', camera: 'side', style: '물감', palette: ['#538b4d', '#dabf7b'] })
    await fixture.run(async page => {
      await page.getByRole('button', { name: '여울 모래', exact: true }).click()
      await openStage(page, '마무리')
      const next = page.getByRole('button', { name: '두 재질 합치기' })
      await next.click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toContainText('탑다운 → 옆모습')
      await expect(dialog).toContainText('물감')
      await expect(dialog).toContainText('#dabf7b')
      await shot(page, 'steps-change')
      await dialog.getByText('취소').click()
      expect(await readCoverPlan(sand)).toBeTruthy()
      await next.click()
      await dialog.getByText('새 값으로 이어 가기').click()
      await expect(currentStage(page)).toHaveText('맵 칠하기')
      await shot(page, 'steps-joined')
    }, 1280)
    const tiles = (await assets()).find(a => a.meta.kind === 'tileset')!
    expect(await readTileRequest(tiles)).toMatchObject({ profile: { version: 5, style: '물감' }, settings: { tileset: { view: 'side' } } })
  } finally { await fixture.dispose() }
})
