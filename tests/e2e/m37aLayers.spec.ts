import { _electron as electron, expect, test, type Locator } from '@playwright/test'
import { writeTestSettings } from './taskFixture'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { newLayerPictureRunId, saveLayerPictureRun } from '../../src/core/ai/layerPictureRuns'
import { hashJson } from '../../src/core/hash'
import { documentHash, StageStore } from '../../src/core/stage'
import { confirmStage, openStage, setFinish, setLayered } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { STAGE_IPC } from '../../src/shared/stages'
import type { LayerCut, LayeredDoc, LoopLayer } from '../../src/shared/layered/types'
import { toStageScreen } from './stageScreen'

const shot = async (page: import('@playwright/test').Page, name: string): Promise<void> => {
  if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, `${name}.png`) })
}

const box = async (locator: Locator) => {
  const b = await locator.boundingBox()
  if (!b) throw new Error('보이지 않습니다')
  return b
}

const ROCK = '#6b625a'
const WATER = '#4a8fd8'
const FOAM = '#e8f4ff'

test('레이어 편집: 끄고 켜기, 혼자 보기, 재생해도 자리가 그대로, 이음새와 판 비교', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-m37a-'))
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    const { asset } = await createKindAsset({
      root: lib.root, name: '바위 폭포', request: '바위 틈 폭포', gameId: null, layered: { template: 'waterfall' },
      settings: { kind: 'prop', prop: { footprint: { cols: 2, rows: 3 }, tileSize: 32, heightAllowance: 2, view: 'quarter', light: null, exitFrame: false } }
    })
    // 04 손질: 80×104 바위 바탕.
    const rock = blankImage(80, 104)
    for (let y = 20; y < 96; y++) for (let x = 14; x < 66; x++) if (x < 30 || x > 50 || y > 84) setPixel(rock, x, y, ROCK)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(80, 104, [ROCK, WATER, FOAM, '#ffffff', '#dff3ff', '#bfe8ff'], await asset.blobs.put(encodePng(rock), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')

    // 레이어 편집 작업본: 물보라 4컷과 물줄기 무늬를 채우고 판 1로 확정한 뒤, 물보라를 하나 더 고쳐 둡니다.
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '04-layers' }
    let view = await openStage(target)
    const doc = view.kindPanel?.layered?.doc
    if (!doc || !view.draft) throw new Error('레이어 문서가 없습니다')
    const cuts: LayerCut[] = []
    const pngs: string[] = []
    for (const [i, durationMs] of [100, 120, 140, 160].entries()) {
      const cut = blankImage(56, 31)
      for (let x = 4 + i * 3; x < 52; x += 6) setPixel(cut, x, 10 + (i % 2) * 4, FOAM)
      const png = encodePng(cut)
      pngs.push(`data:image/png;base64,${png.toString('base64')}`)
      cuts.push({ image: { ...(await asset.blobs.put(png, 'png')), ext: 'png' as const }, durationMs })
    }
    const pattern = blankImage(16, 32)
    for (let y = 0; y < 32; y++) for (let x = 0; x < 16; x++) setPixel(pattern, x, y, (x + y) % 5 ? WATER : FOAM)
    const patternBlob = { ...(await asset.blobs.put(encodePng(pattern), 'png')), ext: 'png' as const }
    const filled: LayeredDoc = {
      ...doc,
      layers: [
        ...doc.layers.map<LoopLayer>((layer) => layer.id === 'spray' && layer.body.kind === 'frames' ? { ...layer, hidden: true, body: { ...layer.body, cuts } }
          : layer.id === 'stream' && layer.body.kind === 'scroll' ? { ...layer, body: { ...layer.body, pattern: patternBlob } } : layer),
        { id: 'empty-frames', name: '새 프레임', x: 0, y: 0, phaseMs: 0, speed: 1, blend: 'normal', prompt: '',
          body: { kind: 'frames', width: 16, height: 16, cuts: [] } }
      ]
    }
    view = await setLayered(target, view.draft.documentHash, filled, '그림 채우기')
    view = await confirmStage(target, view.draft!.documentHash)
    view = await openStage(target)
    const again = view.kindPanel!.layered!.doc
    view = await setLayered(target, view.draft!.documentHash, { ...again, layers: again.layers.filter((layer) => layer.id !== 'sparkle') }, '반짝이는 줄 지우기')

    const finishTarget = { ...target, stageId: '05-prop' }
    const finish = await openStage(finishTarget)
    await setFinish(finishTarget, {
      kind: 'prop', anchor: { x: 40, y: 96 }, collision: { x: 14, y: 84, width: 52, height: 12 }, light: null
    }, finish.draft!.documentHash)
    await new StageStore<PixelDocument>(asset, finishTarget.stageId).commitVersion('human')

    await writeTestSettings(join(temp, 'user-data'))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      await expect(page.getByRole('cell', { name: /레이어 편집 · 작업본 · 1판 다음/ })).toBeVisible()
      await expect(page.getByRole('cell', { name: '마무리 1판 확정', exact: true })).toBeVisible()
      await page.getByRole('button', { name: '바위 폭포', exact: true }).click()
      await toStageScreen(page, '레이어 편집')
      const editor = page.getByTestId('layer-editor')
      await expect(editor).toBeVisible()
      await expect(page.getByTestId('layer-row-spray')).toContainText('4컷')
      await expect(page.getByTestId('layer-row-spray').locator('.layer-state')).toHaveAttribute('title', /컷 그림/)
      await expect(page.getByTestId('layer-row-empty-frames').locator('.layer-state')).toHaveText('그림 없음')
      await shot(page, 'm37a-layers-first')
      const repeat = page.getByRole('region', { name: '반복 막대' })
      await repeat.scrollIntoViewIfNeeded()
      await expect(repeat).toBeInViewport({ ratio: 1 })
      await expect(repeat.getByText('이어진 띠 · 값과 흐르는 그림')).toBeVisible()
      const repeatSpray = repeat.getByRole('button', { name: '물보라', exact: true })
      expect((await box(repeatSpray)).height).toBeGreaterThanOrEqual(36)

      const grid = repeat.locator('.repeat-grid')
      const repeatRows = repeat.locator('.repeat-name')
      const third = await box(repeatRows.nth(2))
      const gridBox = await box(grid)
      expect(third.y + third.height).toBeLessThanOrEqual(gridBox.y + gridBox.height)
      const markerRow = page.getByTestId('layer-row-mist')
      await markerRow.locator('.layer-pick').click()
      const longName = '아주 긴 폭포 안개 레이어 이름 '.repeat(2).trim()
      await page.getByRole('button', { name: '이름 바꾸기', exact: true }).click()
      await page.getByRole('textbox', { name: '새 이름' }).fill(longName)
      await page.getByRole('textbox', { name: '새 이름' }).press('Enter')
      await expect(markerRow.locator('.layer-pick')).toHaveAttribute('aria-pressed', 'true')
      const selectedName = editor.locator('.layer-actions-name')
      await expect(selectedName).toHaveText(longName)
      expect(await selectedName.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
      await editor.getByRole('button', { name: /^되돌리기 · / }).click()
      await expect(markerRow).toContainText('물안개')

      const ruler = repeat.locator('.repeat-ticks')
      const rulerY = (await box(ruler)).y
      expect(await grid.evaluate((el) => { el.scrollTop = el.scrollHeight; return el.scrollTop })).toBeGreaterThan(0)
      expect((await box(ruler)).y).toBe(rulerY)
      await grid.evaluate((el) => { el.scrollTop = 0 })

      const stage = page.getByTestId('layer-stage')
      const fogStore = new StageStore<PixelDocument>(asset, target.stageId)
      const beforeFog = documentHash((await fogStore.readDraft()).document)
      await page.getByTestId('layer-row-stream').locator('.layer-pick').click()
      await page.getByRole('tab', { name: '움직임' }).click()
      await expect(page.getByText('이 팔레트에는 검정(#000000)이 없습니다.', { exact: false })).toBeVisible()
      const hideBase = page.getByRole('button', { name: '바탕 숨기기', exact: true })
      await expect(hideBase).toBeVisible()
      await page.getByRole('button', { name: '멈춤', exact: true }).click()
      const withBase = await stage.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
      await shot(page, 'w157-fog-palette')
      await hideBase.click()
      const showBase = page.getByRole('button', { name: '바탕 보이기', exact: true })
      await expect(showBase).toHaveAttribute('aria-pressed', 'true')
      expect(documentHash((await fogStore.readDraft()).document)).toBe(beforeFog)
      await expect.poll(() => stage.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())).not.toBe(withBase)
      await shot(page, 'w157-fog-base-hidden')
      await showBase.click()
      await expect.poll(() => stage.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())).toBe(withBase)
      await page.getByRole('button', { name: '더하기로 섞기', exact: true }).click()
      await expect.poll(async () => (await fogStore.readDraft()).document.layered?.layers.find(({ id }) => id === 'stream')?.blend).toBe('add')
      await editor.getByRole('button', { name: /^되돌리기 · / }).click()
      await expect.poll(async () => documentHash((await fogStore.readDraft()).document)).toBe(beforeFog)
      const before = await box(stage)
      // 끄고 켜기: 글자가 바뀌고 저장됩니다(작업본에 들어감).
      await page.getByRole('button', { name: '물보라 보이기' }).click()
      await page.getByRole('button', { name: '물보라 숨기기' }).click()
      await expect(page.getByRole('button', { name: '물보라 보이기' })).toHaveText('숨김')
      await expect(page.getByRole('region', { name: '레이어', exact: true })).toContainText('숨김 · 미리 보기만')
      await page.getByRole('button', { name: '물보라 보이기' }).click()
      await expect(page.getByRole('button', { name: '물보라 숨기기' })).toHaveText('보임')
      // 혼자 보기와 재생, 컷 넘기기를 해도 무대 자리와 크기가 그대로.
      await page.getByRole('button', { name: '물보라 혼자 보기' }).click()
      await expect(page.getByTestId('layer-solo-state')).toHaveText('혼자 보기: 물보라')
      await page.getByRole('button', { name: '컷 ▶' }).click()
      await page.getByRole('button', { name: '재생' }).click()
      await page.getByTestId('layer-row-stream').locator('.layer-pick').click()
      await page.getByRole('tab', { name: '움직임' }).click()
      await expect(page.getByTestId('scroll-edge')).toContainText('위아래 가장자리 다른 픽셀')
      expect(await box(stage)).toEqual(before)
      await page.getByRole('button', { name: '물보라 혼자 보기' }).click()

      await page.getByRole('button', { name: '그림 요청', exact: true }).click()
      const scrollRequest = page.getByRole('dialog', { name: '물줄기 그림 요청' })
      const patternTab = scrollRequest.getByRole('button', { name: '무늬', exact: true })
      const mask = scrollRequest.getByRole('button', { name: '마스크', exact: true })
      await expect(patternTab.locator('span')).toBeVisible()
      await expect(mask.locator('span')).toBeHidden()
      await mask.click()
      await expect(patternTab.locator('span')).toBeHidden()
      await expect(mask.locator('span')).toBeVisible()
      await scrollRequest.getByRole('button', { name: '닫기' }).click()

      // [그림 요청]: 컷 그림 레이어는 그림 요청 창이 열리고, 값 레이어는 단추가 없습니다.
      await page.getByTestId('layer-row-spray').locator('.layer-pick').click()
      await page.getByRole('button', { name: '그림 요청', exact: true }).click()
      const request = page.getByRole('dialog', { name: '물보라 그림 요청' })
      await expect(request).toBeVisible()
      expect((await box(request.getByRole('button', { name: '후보 3장 요청', exact: true }))).height).toBeGreaterThanOrEqual(36)
      await page.getByRole('dialog', { name: '물보라 그림 요청' }).getByRole('button', { name: '닫기' }).click()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await page.getByTestId('layer-row-mist').locator('.layer-pick').click()
      await expect(page.getByRole('button', { name: '그림 요청', exact: true })).toHaveCount(0)

      // 오른쪽 칸에는 픽셀 AI 다시 요청이 없고, 템플릿으로 저장은 위쪽 줄에 있습니다.
      await expect(page.getByRole('heading', { name: '다시 요청' })).toHaveCount(0)
      await page.getByRole('button', { name: '템플릿으로 저장' }).click()
      await page.getByRole('textbox', { name: '템플릿 이름' }).fill('내 폭포')
      await page.getByRole('button', { name: '저장', exact: true }).click()
      await expect.poll(() => page.evaluate(async (root) => {
        const result = await window.aixelPropTemplates.list(root)
        return result.ok ? result.value.map(({ name }) => name) : []
      }, lib.root)).toContain('내 폭포')
      expect(await box(stage)).toEqual(before)

      // 이음새: 값 레이어는 계산으로 통과, 프레임은 사람이 봄.
      await page.getByRole('button', { name: '이음새·판 비교' }).click()
      const seam = page.getByRole('region', { name: '끝 → 처음 이음새' })
      await seam.getByRole('button', { name: '물안개' }).click()
      await expect(page.getByTestId('seam-check')).toContainText('이어짐')
      await expect(page.getByTestId('seam-check')).toContainText('800ms ↔ 0ms · 다른 픽셀 0')
      await seam.getByRole('button', { name: '물보라' }).click()
      await expect(page.getByTestId('seam-check')).toContainText('눈으로 확인')
      await expect(page.getByTestId('seam-order')).toContainText('3')
      await seam.getByRole('button', { name: '끝과 처음 밀어 보기' }).click()
      await expect(seam.getByRole('slider', { name: '가운데 선' })).toBeVisible()

      // 판 비교: 판 1과 밀어 보기, 겹쳐 보기 + 투명도, 되돌리기.
      const compare = page.getByRole('region', { name: '판 비교' })
      await expect(compare.getByRole('combobox', { name: '견줄 판' })).toHaveValue('1')
      await expect(compare.getByRole('slider', { name: '판 비교 가운데 선' })).toBeVisible()
      await expect(compare.getByText('왼쪽 작업본 · 오른쪽 1판 · 같은 시각', { exact: true })).toBeVisible()
      await compare.getByRole('button', { name: '겹쳐 보기' }).click()
      await expect(compare.getByRole('slider', { name: '1판' })).toBeVisible()
      await shot(page, 'm37a-layers-seam')
      await expect(compare.getByText(/작업본 레이어 \d+개 덮어씀 · 되돌리기 가능/)).toBeVisible()
      await compare.getByRole('button', { name: '1판으로 되돌리기' }).click()
      await page.getByRole('button', { name: '합친 모습' }).click()
      await expect(page.getByTestId('layer-row-sparkle')).toBeVisible()

      await toStageScreen(page, '마무리')
      await page.getByRole('button', { name: '게임에 보내기', exact: true }).click()
      const send = page.getByRole('dialog', { name: '게임에 보내기' })
      await expect(send.getByText('옛 애드온 · 정지 소품', { exact: false })).toBeVisible()
      await expect(send.getByText('숨긴 레이어 1개도 보냄 · 물보라')).toBeVisible()
      await expect(send.getByText('빈 레이어 2개는 안 보냄 · 새 컷 그림, 아래 거품', { exact: true })).toBeVisible()
      await expect(send.getByText(/눈으로 확인할 컷 이음새.*물보라/)).toBeVisible()
      await expect(send.getByText('Godot에서 해 보기', { exact: true })).toHaveCount(0)
      await send.getByRole('button', { name: '보내기', exact: true }).click()
      await expect(send.getByText('aixel에서 가져오기', { exact: true })).toBeVisible()
      await expect(send.getByText('방에 놓기', { exact: true })).toBeVisible()
      await expect(send.getByText('Godot에서 해 보기', { exact: true })).toBeVisible()
      await send.getByRole('button', { name: '닫기', exact: true }).click()

      await toStageScreen(page, '레이어 편집')
      const spray = page.getByTestId('layer-row-spray')
      await spray.locator('.layer-pick').click()
      await page.getByRole('button', { name: '그림 요청', exact: true }).click()
      const store = new StageStore<PixelDocument>(asset, target.stageId)
      const draft = await store.readDraft()
      const run = await saveLayerPictureRun(asset, {
        assetId: target.assetId, stageId: target.stageId, documentHash: documentHash(draft.document), revision: hashJson(draft)
      }, { layerId: 'spray', part: 'picture', prompt: '물보라 두 컷', count: 2 },
      newLayerPictureRunId(), new Date().toISOString(), { candidates: [{ number: 1, cuts: pngs.slice(0, 2) }], problems: [] })
      await app.evaluate(({ ipcMain }, { channel, run }) => {
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, () => ({ ok: true, runId: run.id, candidates: run.candidates, problems: run.problems }))
      }, { channel: STAGE_IPC.requestLayerPictures, run })
      await request.getByLabel('Codex에 요청').fill('물보라 두 컷')
      await request.getByLabel('컷 수').fill('2')
      await request.getByRole('button', { name: '후보 3장 요청', exact: true }).click()
      await expect(request.getByText('적용하면 2컷 · 끝 2컷 삭제 · 300ms')).toBeVisible()
      await expect(request.getByText('기존 그림 2장 교체')).toBeVisible()
      const savedCuts = async () => {
        const body = (await store.readDraft()).document.layered?.layers.find(({ id }) => id === 'spray')?.body
        return body?.kind === 'frames' ? body.cuts : []
      }
      expect(await savedCuts()).toHaveLength(4)
      await request.getByRole('button', { name: '받기', exact: true }).click()
      await expect(request).toHaveCount(0)
      await expect(spray).toContainText('2컷')
      expect((await savedCuts()).map(({ durationMs }) => durationMs)).toEqual([100, 120])

      const selected = await store.readDraft()
      const seenHash = documentHash(selected.document)
      const savedRun = await saveLayerPictureRun(asset, {
        assetId: target.assetId, stageId: target.stageId, documentHash: seenHash, revision: hashJson(selected)
      }, { layerId: 'spray', part: 'picture', cutId: 'cut-1', prompt: '첫 컷', count: 1 },
      newLayerPictureRunId(), new Date().toISOString(), { candidates: [{ number: 1, cuts: pngs.slice(2, 3) }], problems: [] })
      const next = selected.document.layered!
      const beforeCuts = await savedCuts()
      const selection = { part: 'picture' as const, cutId: 'cut-1', prompt: '첫 컷', x: 0, y: 0, cuts: savedRun.candidates[0].cuts }
      expect(await page.evaluate(({ target, seenHash, selection }) => window.aixelStages.putLayerImage(target, seenHash, 'spray', {
        ...selection, cutId: 'cut-2'
      }), { target, seenHash, selection })).toMatchObject({ ok: false, error: expect.stringContaining('실행 기록') })
      await setLayered(target, seenHash, {
        ...next, layers: next.layers.map(layer => layer.id === 'spray' ? { ...layer, x: layer.x + 1 } : layer)
      }, '물보라 옮기기')
      expect(await store.undo()).not.toBeNull()
      expect(documentHash((await store.readDraft()).document)).toBe(seenHash)
      expect(await page.evaluate((target) => window.aixelStages.layerPictureHistory(target), target)).toMatchObject({
        ok: true, runs: expect.arrayContaining([expect.objectContaining({ id: savedRun.id, current: false })])
      })
      expect(await page.evaluate(({ target, seenHash, selection }) => window.aixelStages.putLayerImage(target, seenHash, 'spray', selection),
        { target, seenHash, selection })).toMatchObject({ ok: false, error: expect.stringContaining('작업본이 바뀌었습니다') })
      expect(await savedCuts()).toEqual(beforeCuts)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
