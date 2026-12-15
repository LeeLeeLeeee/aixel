import { _electron as electron, expect, test } from '@playwright/test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { addReferenceLayer } from '../../src/core/methods/pixel/docChanges'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { EDITOR_IPC, type AixelEditorApi } from '../../src/shared/api'
import { prepareTaskFixture, writeClassicSettings } from './taskFixture'

const DARK = '#14121a'
const RED = '#c0602e'
const GREEN = '#8ea26a'

// Opens the built app, opens an asset in the editor, draws, undoes, and sees an AI edit from outside.
// AIXEL_E2E_PICTURE uses a real picture (copy) instead of the small sample; AIXEL_E2E_SHOTS saves screenshots there.
test('editor draws, undoes, refuses a clashing edit and shows outside edits', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-e2e-ed-'))
  const shots = process.env.AIXEL_E2E_SHOTS
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const lib = await createLibrary(join(temp, 'lib'), '시험')
    let png = process.env.AIXEL_E2E_PICTURE
    if (!png) {
      const image = blankImage(24, 16)
      for (let i = 4; i < 12; i++) setPixel(image, i, 8, DARK)
      setPixel(image, 10, 14, RED)
      png = join(temp, '기준그림.png')
      await writeFile(png, encodePng(image))
    }
    const { assetId, palette } = await importPicture(lib, png, { name: '생쥐 2' })
    const extra = [RED, GREEN].filter((c) => !palette.includes(c))
    const ai = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    if (extra.length > 0) {
      const d = await ai.readDraft()
      await ai.applyEdit({
        author: 'tool:test',
        reason: '시험 색',
        baseHash: documentHash(d.document),
        changes: [{ type: 'value', path: ['palette'], before: d.document.palette, after: [...d.document.palette, ...extra] }]
      })
    }

    // A reference picture with one colour that is not in the palette, then a confirmed v1 to compare with.
    const refImage = blankImage(8, 8)
    setPixel(refImage, 0, 6, '#96a662')
    const refBlob = await ai.asset.blobs.put(encodePng(refImage), 'png')
    const withRef = await ai.readDraft()
    await ai.applyEdit({ author: 'tool:test', reason: '밑그림', baseHash: documentHash(withRef.document), changes: addReferenceLayer(withRef.document, refBlob, '디자인 v2').changes })
    await ai.commitVersion('human')

    await writeClassicSettings(join(temp, 'user-data'))
    app = await electron.launch({ args: ['.', `--user-data-dir=${join(temp, 'user-data')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    // The library opens the stage screen; 직접 고치기 opens the editor.
    await page.getByRole('button', { name: '생쥐 2' }).click()
    const effect = page.locator('.asset-finish')
    await expect(effect.locator('summary')).toHaveText('더 보기')
    await expect(effect.getByText('보낼 때 덧그리기 · 꺼짐')).toBeHidden()
    await effect.locator('summary').click()
    const effectOutline = effect.getByRole('checkbox', { name: '보낼 때 외곽선', exact: true })
    await effectOutline.check()
    await expect(effect.getByText('보낼 때 덧그리기 · 외곽선')).toBeVisible()
    await expect(page.getByText('외곽선은 보낼 때 그림', { exact: true })).toBeVisible()
    const effectToggle = page.getByRole('group', { name: '보낼 때 외곽선 전후 보기' })
    const effectAfter = effectToggle.getByRole('button', { name: '외곽선 입힌 뒤' })
    const effectBefore = effectToggle.getByRole('button', { name: '외곽선 입히기 전' })
    await expect(effectAfter).toHaveAttribute('aria-pressed', 'true')
    const editButton = page.getByRole('button', { name: '직접 고치기' })
    const beforeEffectToggle = await editButton.boundingBox()
    await effectBefore.click()
    await expect(effectBefore).toHaveAttribute('aria-pressed', 'true')
    expect(await editButton.boundingBox()).toEqual(beforeEffectToggle)
    await effectAfter.click()
    // W66 U15: the press on the before/after buttons (outside the pop-up) closed it; open it again.
    await expect(effectOutline).toBeHidden()
    await effect.locator('summary').click()
    await effectOutline.uncheck()
    await effect.locator('summary').click()
    const outlineSetting = page.getByRole('checkbox', { name: '외곽선 필수' })
    await expect(outlineSetting).toBeChecked()
    const beforeToggle = await editButton.boundingBox()
    await outlineSetting.uncheck()
    await expect(page.getByText('외곽선 검사: 선택', { exact: true })).toBeVisible()
    await expect(outlineSetting).toBeEnabled()
    expect(await editButton.boundingBox()).toEqual(beforeToggle)
    expect((await openAsset(lib, assetId)).meta.outline).toBe(false)
    await editButton.click()
    await expect(page.locator('h1')).toContainText('손질 · 편집기')
    const base = (extra.length > 0 ? 1 : 0) + 1
    await expect(page.locator('.ed-history-row')).toHaveCount(base)

    const pencil = page.getByRole('button', { name: '연필', exact: true })
    await page.getByRole('button', { name: '지우개', exact: true }).click()
    await page.locator('body').dispatchEvent('keydown', { key: 'ㅠ', code: 'KeyB', bubbles: true })
    await expect(pencil).toHaveAttribute('aria-pressed', 'true')

    await expect(page.getByRole('status').filter({ hasText: '? 단축키 전체 보기' })).toBeVisible()
    const shortcuts = page.getByRole('dialog', { name: '단축키', exact: true })
    const shortcutsButton = page.getByRole('button', { name: '단축키', exact: true })
    await shortcutsButton.click()
    await expect(shortcuts).toBeVisible()
    await expect(shortcuts.getByRole('button', { name: '닫기' })).toBeFocused()
    await expect(shortcuts.getByText('부위·동작 단계', { exact: true })).toBeVisible()
    await shortcuts.getByRole('heading', { name: '도구', exact: true }).click()
    await expect(shortcuts).toBeVisible()
    await page.keyboard.press('e')
    await page.keyboard.press('Escape')
    await expect(shortcuts).toBeHidden()
    await expect(shortcutsButton).toBeFocused()
    await expect(pencil).toHaveAttribute('aria-pressed', 'true')

    await page.locator('body').dispatchEvent('keydown', { key: 'Process', code: 'Slash', shiftKey: true, bubbles: true })
    await expect(shortcuts).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(shortcuts).toBeHidden()

    await shortcutsButton.click()
    await expect(shortcuts).toBeVisible()
    await page.mouse.click(8, 8)
    await expect(shortcuts).toBeHidden()

    // Escape dismisses the shortcuts dialog first and leaves the request open.
    const requestButton = page.getByRole('button', { name: 'AI에게 다시 요청', exact: true })
    const request = page.locator('.ed-run-form')
    await requestButton.click()
    await expect(request).toBeVisible()
    await expect(requestButton).toBeFocused()
    await page.keyboard.press('Shift+/')
    await expect(shortcuts).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(shortcuts).toBeHidden()
    await expect(request).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(request).toBeHidden()

    const shortcutsPosition = await shortcutsButton.boundingBox()
    const state = page.locator('.ed-state-short')
    await expect(state).toContainText('작업본과 같음')
    // Pick red, draw a line from (0, 0).
    await page.getByRole('button', { name: RED, exact: true }).click()
    const hit = page.locator('.ed-hit')
    const box = await hit.boundingBox()
    if (!box) throw new Error('no canvas')
    const zoomText = await page.locator('.ed-zoom span').innerText()
    const zoom = Number.parseInt(zoomText, 10)
    const at = (x: number, y: number): [number, number] => [box.x + x * zoom + zoom / 2, box.y + y * zoom + zoom / 2]
    await page.mouse.move(...at(0, 0))
    await page.mouse.down()
    await page.mouse.move(...at(3, 0))
    await page.mouse.up()
    await expect(page.locator('.ed-history-row')).toHaveCount(base + 1)
    await expect(page.locator('.ed-history-row').first()).toContainText('4픽셀')
    await expect(state).toContainText('판 뒤로 고친 것 있음')
    expect(await shortcutsButton.boundingBox()).toEqual(shortcutsPosition)
    await expect(page.locator('.ed-cursor')).toContainText('픽셀 (3, 0)')

    // The selected palette color outlines the new stroke as one undoable edit.
    if (shots) await page.screenshot({ path: join(shots, 'editor-finish-before.png') })
    await page.getByRole('button', { name: palette.includes(DARK) ? DARK : GREEN, exact: true }).click()
    await page.keyboard.press('t')
    const tools = page.getByRole('group', { name: '마우스 옆 도구' })
    await tools.getByRole('button', { name: '외곽선 그리기', exact: true }).click()
    await expect(tools).toBeHidden()
    const outlineDialog = page.getByRole('dialog', { name: '외곽선 그리기' })
    const edgeWarning = outlineDialog.getByText(/투명 여백 검사에 걸릴 수 있음/)
    if (!process.env.AIXEL_E2E_PICTURE) await expect(edgeWarning).toHaveText('캔버스 끝줄 3픽셀 채움 · 투명 여백 검사에 걸릴 수 있음')
    await outlineDialog.getByRole('button', { name: '결과 그대로' }).click()
    if (!process.env.AIXEL_E2E_PICTURE) await expect(edgeWarning).toBeVisible()
    await outlineDialog.getByRole('button', { name: '바뀔 픽셀만 밝게' }).click()
    await page.mouse.click(...at(0, 0))
    await expect(page.locator('.ed-msg')).toContainText('외곽선 그리기 닫기 먼저')
    await outlineDialog.getByRole('checkbox', { name: '외곽선' }).uncheck()
    await expect(edgeWarning).toHaveCount(0)
    await expect(outlineDialog.getByRole('button', { name: '그리기' })).toBeDisabled()
    await outlineDialog.getByRole('checkbox', { name: '그늘색' }).check()
    await outlineDialog.getByRole('group', { name: '빛 방향' }).getByRole('button', { name: '오른쪽 위' }).click()
    await outlineDialog.getByRole('checkbox', { name: '안티에일리어싱' }).check()
    await outlineDialog.getByRole('group', { name: '최소 길이' }).getByRole('button', { name: '3픽셀 이상' }).click()
    await expect(outlineDialog.getByRole('group', { name: '최소 길이' })).toContainText('3픽셀 이상 이어진 꺾임만')
    await outlineDialog.getByRole('checkbox', { name: '외곽선' }).check()
    if (!process.env.AIXEL_E2E_PICTURE) await outlineDialog.getByRole('group', { name: '색', exact: true }).getByRole('button', { name: '칠할 색' }).click()
    await expect(outlineDialog.getByText(/바뀔 픽셀 \d+개/)).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, 'editor-finish-dialog.png') })
    await outlineDialog.getByRole('button', { name: '그리기', exact: true }).click()
    await expect(page.locator('.ed-history-row')).toHaveCount(base + 2)
    await expect.soft(page.locator('.ed-msg').filter({ hasText: '외곽선 그리기 닫기 먼저' })).toHaveCount(0, { timeout: 1500 })
    await expect(page.locator('.ed-history-row').first()).toContainText('외곽선 그리기')
    if (shots) await page.screenshot({ path: join(shots, 'editor-finish-after.png') })
    await page.locator('body').dispatchEvent('keydown', { key: 'ㅋ', code: 'KeyZ', metaKey: true, bubbles: true })
    await expect(page.locator('.ed-history-row')).toHaveCount(base + 1)

    // An AI run paints (1, 1) from outside: the window reads it again.
    let d = await ai.readDraft()
    await ai.applyEdit({ author: 'run:r7-codex', reason: '눈을 한 칸 넓힘', baseHash: documentHash(d.document), changes: [{ type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 1, y: 1, before: null, after: GREEN }] } as never] })
    await expect(page.locator('.ed-msg')).toContainText('다른 창(AI나 명령)이 작업본을 고쳐서 새로 읽었습니다')
    await expect(page.locator('.ed-history-row')).toHaveCount(base + 2)
    await expect(page.locator('.ed-history-row').first()).toContainText('실행 r7-codex')

    // A person's edit computed from the picture before an AI edit to the same cell is refused by the before check.
    // (Sent through the window's API so the timing is certain; the window re-reads the AI edit on its own.)
    d = await ai.readDraft()
    await ai.applyEdit({ author: 'run:r7-codex', reason: '배 아래 칸', baseHash: documentHash(d.document), changes: [{ type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 2, y: 2, before: null, after: GREEN }] } as never] })
    await expect(page.locator('.ed-history-row')).toHaveCount(base + 3)
    const target = { root: lib.root, assetId }
    const clash = await page.evaluate(
      (t) => (globalThis as unknown as { aixelEditor: AixelEditorApi }).aixelEditor.editorAct(t, { type: 'cells', layerId: 'body', cells: [{ x: 2, y: 2, before: null, after: '#c0602e' }] }),
      target
    )
    expect(clash.ok).toBe(false)
    if (!clash.ok) expect(clash.error).toBe('편집 충돌 · 다른 창이나 AI가 같은 픽셀을 먼저 고침')
    if (!clash.ok) expect(clash.errorDetail).toContain('before와 달라')
    if (shots) await page.screenshot({ path: join(shots, 'editor-outside-change.png') })

    // Undo takes back the newest entry, whoever made it.
    const rows = await page.locator('.ed-history-row').count()
    await page.getByRole('button', { name: '되돌리기' }).click()
    await expect(page.locator('.ed-history-row')).toHaveCount(rows - 1)
    await page.getByRole('button', { name: '다시 하기' }).click()
    await expect(page.locator('.ed-history-row')).toHaveCount(rows)

    // Option+Shift+F does not fill the red selection with green. Moving it is the only new edit.
    await page.getByRole('button', { name: GREEN, exact: true }).click()
    await page.getByRole('button', { name: '사각형 선택' }).click()
    await page.mouse.move(...at(0, 0))
    await page.mouse.down()
    await page.mouse.move(...at(3, 0))
    await page.mouse.up()
    await expect(page.locator('.ed-sel')).toBeVisible()
    await page.locator('body').dispatchEvent('keydown', { key: 'Ï', code: 'KeyF', altKey: true, shiftKey: true, bubbles: true })
    await expect(page.locator('.ed-msg').filter({ hasText: '픽셀 채움' })).toHaveCount(0)
    await page.keyboard.press('ArrowDown')
    await expect(page.locator('.ed-history-row')).toHaveCount(rows + 1)
    await expect(page.locator('.ed-history-row').first()).toContainText('손으로 고침')
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: '연필' }).click()

    await page.getByRole('button', { name: palette.includes(DARK) ? DARK : GREEN, exact: true }).click()

    // A stroke keeps the cells it started on: an AI edit to one of them while the button is held is refused,
    // not painted over, even though the window re-read the AI edit before the button came up.
    d = await ai.readDraft()
    const bodyLayer = d.document.layers.find((l) => l.id === 'body')
    if (!bodyLayer) throw new Error('no body layer')
    const was = (await layerGrid(d.document, { blobs: ai.asset.blobs }, bodyLayer, 'f1')).cells[6]
    await page.mouse.move(...at(5, 0))
    await page.mouse.down()
    await page.mouse.move(...at(6, 0))
    await ai.applyEdit({ author: 'run:r7-codex', reason: '획 도중', baseHash: documentHash(d.document), changes: [{ type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 6, y: 0, before: was, after: was === GREEN ? DARK : GREEN }] } as never] })
    await expect(page.locator('.ed-history-row')).toHaveCount(rows + 2)
    await page.mouse.up()
    await expect(page.locator('.ed-msg')).toContainText('같은 픽셀을 먼저 고침')
    // W77 Z4: the short line in the bar, the main process's own words folded under 자세한 오류.
    await expect(page.locator('.ed-msg-detail summary')).toHaveText('자세한 오류')
    await expect(page.locator('.ed-msg-detail pre')).toContainText('before와 달라')
    await expect(page.locator('.ed-history-row')).toHaveCount(rows + 2)

    // Grid off, flip on (design 3-1e).
    await page.getByRole('button', { name: /격자/ }).click()
    await page.getByRole('button', { name: /좌우 뒤집어 보기/ }).click()
    if (shots) await page.screenshot({ path: join(shots, 'editor-grid-off-flip-on.png') })
    await page.getByRole('button', { name: /좌우 뒤집어 보기/ }).click()
    await page.getByRole('button', { name: /격자/ }).click()

    // The picker refuses a reference colour outside the palette and offers the nearest one (design 3-1d).
    await page.getByRole('button', { name: '스포이트' }).click()
    await page.mouse.click(...at(0, 6))
    await expect(page.locator('.ed-pal-note')).toContainText('#96a662 팔레트에 없음')
    if (shots) await page.screenshot({ path: join(shots, 'editor-picker-refused.png') })
    await page.getByRole('button', { name: '가장 가까운 색 쓰기' }).click()
    await expect(page.locator('.ed-pal-note')).toContainText('가장 가까운 색')
    if (shots) await page.screenshot({ path: join(shots, 'editor-nearest-colour.png') })

    // Before/after slider against the confirmed v1.
    await page.getByRole('button', { name: /전후 비교/ }).click()
    await expect(page.locator('.ed-tag').last()).toContainText('픽셀 다름')
    if (shots) await page.screenshot({ path: join(shots, 'editor-compare.png') })
    await page.getByRole('button', { name: /전후 비교/ }).click()

    // While comparing, arrows and Delete do not change cells, even with a selection made before.
    await page.getByRole('button', { name: '사각형 선택' }).click()
    await page.mouse.move(...at(0, 1))
    await page.mouse.down()
    await page.mouse.move(...at(3, 1))
    await page.mouse.up()
    const kept = await page.locator('.ed-history-row').count()
    await page.getByRole('button', { name: /전후 비교/ }).click()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Delete')
    await expect(page.locator('.ed-msg')).toContainText('비교 중 · 고치기 잠김 · 「전후 비교」 끄기')
    await expect(page.locator('.ed-history-row')).toHaveCount(kept)
    await page.getByRole('button', { name: /전후 비교/ }).click()
    await page.keyboard.press('Escape')

    // Add a colour that is not in the palette yet, then the picker refuses a reference colour and offers the nearest.
    await page.getByRole('button', { name: '색 추가' }).click()
    const colorInput = page.getByLabel('색 값')
    await colorInput.fill('#2a5a7b')
    await colorInput.dispatchEvent('keydown', { key: 'ㅠ', code: 'KeyB', bubbles: true })
    await expect(pencil).toHaveAttribute('aria-pressed', 'false')
    await page.getByRole('button', { name: '넣기' }).click()
    await expect(page.getByRole('button', { name: '#2a5a7b', exact: true })).toBeVisible()
    if (shots) await page.screenshot({ path: join(shots, 'editor-touch.png') })

    // Paste reports the result even when the destination already has the copied color.
    await page.getByRole('button', { name: '사각형 선택' }).click()
    await page.mouse.click(...at(0, 1))
    await page.keyboard.press('ControlOrMeta+c')
    // Esc lets go of the area (and its action row, which may sit over the next cell) before picking a new one.
    await page.keyboard.press('Escape')
    await page.mouse.click(...at(0, 2))
    const beforePaste = await page.locator('.ed-history-row').count()
    await page.keyboard.press('ControlOrMeta+v')
    await expect(page.locator('.ed-history-row')).toHaveCount(beforePaste + 1)
    await expect(page.locator('.ed-msg')).toHaveText('1픽셀 붙임')
    await page.keyboard.press('ControlOrMeta+v')
    await expect(page.locator('.ed-msg')).toHaveText('붙일 곳에 바뀔 것 없음')
    await expect(page.locator('.ed-history-row')).toHaveCount(beforePaste + 1)
    await page.keyboard.press('Escape')
    await page.getByRole('button', { name: GREEN, exact: true }).click()
    await page.keyboard.press('r')
    await page.mouse.click(...at(0, 1))
    const swapNotice = page.locator('.ed-msg').filter({ hasText: '(레이어 전체)' })
    await expect(swapNotice).toBeVisible()
    await page.keyboard.press('m')
    await expect.soft(swapNotice).toHaveCount(0, { timeout: 1500 })

    await page.getByRole('button', { name: /^1배 미리 보기/ }).click()
    await expect(page.getByText('미리 볼 그림 있는 다른 캐릭터 없음', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: /^1배 미리 보기/ }).click()

    const addLayer = page.locator('.ed-layer-actions').getByRole('button', { name: '새 레이어', exact: true })
    const newRows = page.locator('.ed-layer-row').filter({ has: page.getByRole('button', { name: '새 레이어', exact: true }) })
    await page.keyboard.press('b')
    await page.getByRole('button', { name: GREEN, exact: true }).click()
    const beforeAdd = (await ai.readDraft()).document
    const savedBodyCells = async (document: PixelDocument): Promise<(string | null)[]> => {
      const layer = document.layers.find(({ id }) => id === 'body')
      if (!layer) throw new Error('no body layer')
      return (await layerGrid(document, { blobs: ai.asset.blobs }, layer, 'f1')).cells
    }
    const beforeCells = await savedBodyCells(beforeAdd)
    await app.evaluate(({ ipcMain }, channel) => {
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
      const original = handlers.get(channel)
      if (!original) throw new Error('no editor action handler')
      let firstAdd = true
      ipcMain.removeHandler(channel)
      ipcMain.handle(channel, async (...args) => {
        const action = args[2] as { type: string }
        if (!firstAdd || action.type !== 'addLayer') return original(...args)
        firstAdd = false
        const released = new Promise<void>((resolve) => ipcMain.once('test:layer-added', () => resolve()))
        const result = await original(...args)
        await released
        return result
      })
    }, EDITOR_IPC.act)
    await addLayer.click()
    await expect.poll(async () => (await ai.readDraft()).document.layers.length).toBe(beforeAdd.layers.length + 1)
    await expect(newRows).toHaveCount(0)
    await expect(page.locator('.ed-hint')).toContainText('새 레이어 저장 중')
    // Begin a stroke while the response is held, then end it after the new layer is selected.
    await page.mouse.move(...at(0, 3))
    await page.mouse.down()
    await page.mouse.move(...at(1, 3))
    await app.evaluate(({ ipcMain }) => { ipcMain.emit('test:layer-added') })
    await expect(newRows).toHaveCount(1)
    await expect(newRows.first()).toContainText('고치는 중')
    await page.mouse.move(...at(2, 3))
    await page.mouse.up()
    await addLayer.click()
    await expect(newRows).toHaveCount(2)
    await expect(newRows.first()).toContainText('고치는 중')
    await expect(newRows.last()).not.toContainText('고치는 중')
    const added = (await ai.readDraft()).document.layers.at(-1)
    if (!added) throw new Error('no new layer')
    await page.mouse.click(...at(0, 3))
    await expect.poll(async () => {
      const { document } = await ai.readDraft()
      const layer = document.layers.find(({ id }) => id === added.id)
      return layer && (await layerGrid(document, { blobs: ai.asset.blobs }, layer, 'f1')).cells[3 * document.width]
    }).toBe(GREEN)
    const afterAdd = (await ai.readDraft()).document
    const afterCells = await savedBodyCells(afterAdd)
    const start = 3 * afterAdd.width
    expect(afterCells.slice(start, start + 3)).toEqual(beforeCells.slice(start, start + 3))
    await page.locator('.ed-layer-actions').getByRole('button', { name: '새 이펙트' }).click()
    const activeLayer = page.locator('.ed-layer-row').filter({ hasText: '고치는 중' })
    await expect(activeLayer.getByRole('button', { name: 'fx.이펙트', exact: true })).toBeVisible()
  } finally {
    await app?.close()
    await rm(temp, { recursive: true, force: true })
  }
})

test('W74 E03 · 선택 편집의 범위와 외부 저장 뒤 다시 연 작업본을 확인한다', async () => {
  registerBuiltinMethods()
  const fixture = await prepareTaskFixture('선택 편집')
  let app: Awaited<ReturnType<typeof electron.launch>> | undefined
  try {
    const width = 24
    const image = blankImage(width, 16)
    for (const y of [1, 5]) {
      setPixel(image, 1, y, RED)
      setPixel(image, 2, y, DARK)
      setPixel(image, 5, y, GREEN)
    }
    const png = join(fixture.library.root, '그림.png')
    await writeFile(png, encodePng(image))
    const { assetId } = await importPicture(fixture.library, png, { name: '선택 그림' })
    const stage = new StageStore<PixelDocument>(await openAsset(fixture.library, assetId), '04-touch')
    const readGrid = async () => {
      const { document } = await stage.readDraft()
      const body = document.layers.find((layer) => layer.id === 'body')!
      return (await layerGrid(document, { blobs: stage.asset.blobs }, body, 'f1')).cells
    }
    const hash = async () => documentHash((await stage.readDraft()).document)
    const outside = async (x: number, y: number, reason: string) => stage.applyEdit({
      author: 'run:r7-codex', reason, baseHash: await hash(),
      changes: [{ type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x, y, before: null, after: GREEN }] } as never]
    })
    const expected = [...await readGrid()]
    const cell = (x: number, y: number) => y * width + x

    await writeClassicSettings(fixture.userData)
    app = await electron.launch(fixture.launch)
    const page = await app.firstWindow()
    await page.setViewportSize({ width: 1440, height: 900 })
    const button = (label: string | RegExp) => page.getByRole('button', { name: label, exact: typeof label === 'string' })
    await button('선택 그림').click()
    await button('직접 고치기').click()
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('손질 · 편집기')
    const hit = (await page.locator('.ed-hit').boundingBox())!
    const zoom = parseInt(await page.locator('.ed-zoom span').innerText(), 10)
    const point = (x: number, y: number): [number, number] =>
      [hit.x + (x + 0.5) * zoom, hit.y + (y + 0.5) * zoom]
    const select = async (y: number) => {
      await button('사각형 선택').click()
      await page.mouse.move(...point(1, y))
      await page.mouse.down()
      await page.mouse.move(...point(2, y))
      await page.mouse.up()
      await expect(page.locator('.ed-sel')).toBeVisible()
    }

    await button(RED).click()
    await page.mouse.click(...point(15, 3))
    expected[cell(15, 3)] = RED
    await expect.poll(readGrid).toEqual(expected)
    const paintedHash = await hash()
    await select(1)
    await page.getByRole('toolbar', { name: '고른 영역' }).getByRole('button', { name: /^좌우 뒤집기/ }).press('Enter')
    expected[cell(1, 1)] = DARK
    expected[cell(2, 1)] = RED
    await expect.poll(readGrid).toEqual(expected)
    await button('되돌리기').click()
    await expect.poll(hash).toBe(paintedHash)
    await button('다시 하기').click()
    await expect.poll(readGrid).toEqual(expected)
    await page.keyboard.press('Escape')

    await select(5)
    const beforeDrag = await hash()
    await page.mouse.move(...point(1, 5))
    await page.mouse.down()
    await page.mouse.move(...point(1, 7))
    await page.keyboard.press('Escape')
    await page.mouse.up()
    await expect(page.locator('.ed-msg')).toContainText('영역 끌기 취소함')
    expect(await hash()).toBe(beforeDrag)
    await page.keyboard.press('ArrowDown')
    expected[cell(1, 5)] = expected[cell(2, 5)] = null
    expected[cell(1, 6)] = RED
    expected[cell(2, 6)] = DARK
    await expect.poll(readGrid).toEqual(expected)
    await page.keyboard.press('ControlOrMeta+c')
    await expect(page.locator('.ed-msg')).toContainText('2×1px 복사함')
    await page.keyboard.press('Escape')
    await button('연필').click()
    await page.mouse.move(...point(10, 10))
    await page.keyboard.press('ControlOrMeta+v')
    expected[cell(10, 10)] = RED
    expected[cell(11, 10)] = DARK
    await expect.poll(readGrid).toEqual(expected)

    const history = page.locator('.ed-history-row').first()
    await outside(19, 9, '다른 창에서 한 칸')
    await expect(page.locator('.ed-msg')).toContainText('다른 창(AI나 명령)이 작업본을 고쳐서 새로 읽었습니다')
    await expect(history).toContainText('다른 창에서 한 칸')
    expected[cell(19, 9)] = GREEN
    expect(await readGrid()).toEqual(expected)

    await button('연필').click()
    await page.mouse.move(...point(19, 13))
    await page.mouse.down()
    await page.mouse.move(...point(20, 13))
    await outside(20, 13, '획 도중 한 칸')
    await expect(history).toContainText('획 도중 한 칸')
    const outsideHash = await hash()
    await page.mouse.up()
    await expect(page.locator('.ed-msg')).toContainText('같은 픽셀을 먼저 고침')
    // W77 Z4: the short line in the bar, the main process's own words folded under 자세한 오류.
    await expect(page.locator('.ed-msg-detail summary')).toHaveText('자세한 오류')
    await expect(page.locator('.ed-msg-detail pre')).toContainText('before와 달라')
    expected[cell(20, 13)] = GREEN
    expect(await readGrid()).toEqual(expected)
    expect(await hash()).toBe(outsideHash)

    await button('단계 화면으로').click()
    await button('직접 고치기').click()
    await expect(history).toContainText('획 도중 한 칸')
    expect(await hash()).toBe(outsideHash)
    expect(await readGrid()).toEqual(expected)
  } finally {
    await app?.close()
    await fixture.dispose()
  }
})
