import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareEffectWorkspace } from '../../src/core/effectFrames'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { EditorSession } from '../../src/main/editorService'
import { EFFECT_FINISH_STAGE, EFFECT_FRAMES_STAGE } from '../../src/shared/kinds'
import { RUN_IPC } from '../../src/shared/runs'
import { STAGE_IPC, type StageTarget } from '../../src/shared/stages'
import { pauseIpc } from './taskFixture'

test('그림 이펙트 작업 화면에서 컷을 잠그고, 빈 컷을 받고, 다시 그린 후보를 비교하고, 한 번만 마무리한다', async () => {
  test.setTimeout(90_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w81-effects-'))
  try {
    const root = join(temp, 'library')
    await createLibrary(root, '그림 이펙트 시험')
    const profile = { schemaVersion: 1, version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      style: null, referenceHeight: 44, characters: [], items: [] }
    await writeJsonAtomic(join(libraryPaths.profiles(root), 'a-other.json'), { ...profile, gameId: 'a-other', palette: ['#000000', '#ffffff'] })
    await writeJsonAtomic(join(libraryPaths.profiles(root), 'z-linked.json'), { ...profile, gameId: 'z-linked', palette: ['#7ab8ff', '#ffffff'] })
    const { asset } = await createKindAsset({
      root, name: '푸른 불씨', request: '푸른 불씨가 번진다', gameId: 'z-linked',
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 4, durationMs: 120, loop: true } }
    })
    const image = blankImage(16, 16)
    for (let y = 6; y < 10; y++) for (let x = 6; x < 10; x++) setPixel(image, x, y, '#7ab8ff')
    const first = new StageStore<PixelDocument>(asset, '02-pixel')
    await first.createDraft(pixelDocument(16, 16, ['#7ab8ff', '#ffffff'], await asset.blobs.put(encodePng(image), 'png')), 'human')
    await first.commitVersion('human')

    const user = join(temp, 'user')
    const bin = join(temp, 'bin')
    await Promise.all([mkdir(user), mkdir(bin)])
    await writeFile(join(user, 'stage-settings.json'), JSON.stringify({ workspace: true, defaultTool: 'codex', agyDraw: false }))
    await writeFile(join(bin, 'codex'), [
      '#!/bin/sh', 'mkdir -p out',
      'cp reference-01.png out/candidate-1.png',
      'printf \'%s\\n\' \'{"type":"turn.completed"}\''
    ].join('\n') + '\n', { mode: 0o755 })
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${user}`],
      env: { ...process.env, AIXEL_LIBRARY: root, PATH: `${bin}:${process.env.PATH ?? ''}` }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const target = { root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
      const frames = new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE)
      const finish = new StageStore<PixelDocument>(asset, EFFECT_FINISH_STAGE)
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button('푸른 불씨').click()
      const legacyFrames = page.locator('.strip-box[title="프레임"]')
      await expect(page.locator('.ws').or(legacyFrames).first()).toBeVisible()
      if (await legacyFrames.isVisible()) await legacyFrames.click()
      const heads = page.locator('.wt-cut')
      await expect(heads).toHaveCount(4)
      const initial = await frames.readDraft()
      const [left, second, third, right] = initial.document.frames
      expect(initial.document.effectCuts).toMatchObject({
        [left.id]: { key: true, locked: true }, [right.id]: { key: true, locked: false }
      })
      await expect(button('사이 컷 요청')).toBeDisabled()
      await expect(page.locator('.ws-next')).toBeEnabled()

      const paint = async (n: number) => {
        await heads.nth(n).click()
        const hit = page.locator('.ed-hit')
        await expect(hit).toBeVisible()
        const box = await hit.boundingBox()
        if (!box) throw new Error('그림 칸이 없습니다.')
        await hit.click({ position: { x: box.width / 2, y: box.height / 2 } })
      }
      await paint(3)
      await expect(button('사이 컷 요청')).toBeEnabled()
      await paint(2)
      await expect(button('잠금')).toBeEnabled()
      await button('잠금').click()
      await expect(button('잠금 해제')).toBeEnabled()
      const before = (await frames.readDraft()).document
      const blocked = await page.evaluate(async ({ target, left, right, denied }) => {
        const read = await window.aixelStages.readStage(target)
        if (!read.ok || !read.stage.draft) throw new Error('작업본이 없습니다.')
        const draftHash = read.stage.draft.documentHash
        const worker = { type: 'cli' as const, choice: { tool: 'codex' as const, account: null, model: null, effort: 'medium' as const } }
        return window.aixelRuns.startRun({
          target, worker, seenDraftHash: draftHash, task: { kind: 'redo', redo: {
            kind: 'cuts', frameIds: [denied], reason: '잠긴 컷', overwriteHand: true, between: { leftId: left, rightId: right }
          } }
        })
      }, { target, left: left.id, right: right.id, denied: third.id })
      expect(blocked).toMatchObject({ ok: false, error: expect.stringContaining('잠기지 않은 컷') })

      const request = async (description: string) => {
        await heads.nth(1).click()
        await button('사이 컷 요청').click()
        const dialog = page.getByRole('dialog', { name: '사이 컷 요청' })
        await expect(dialog.getByRole('checkbox', { name: description })).toBeChecked()
        await expect(dialog.getByRole('checkbox')).toHaveCount(1)
        await dialog.getByRole('button', { name: '그리기 요청' }).click()
        await expect(button('후보 받기')).toBeEnabled({ timeout: 20_000 })
      }
      await request('컷 2 · 빈 컷')
      await expect(page.getByRole('img', { name: '빈 컷' })).toBeVisible()
      await expect(page.locator('.fx-preview figcaption')).toHaveText(['앞 키컷', '빈 컷', '후보', '뒤 키컷'])
      await button('후보 받기').click()
      await expect(button('후보 받기')).toBeHidden()
      const accepted = (await frames.readDraft()).document
      expect(accepted.frames).toEqual(before.frames)
      expect(accepted.effectCuts).toEqual(before.effectCuts)
      const cel = (doc: PixelDocument, id: string) => doc.layers[0].kind === 'pixel' ? doc.layers[0].cels[id] : undefined
      for (const { id } of [left, third, right]) expect(cel(accepted, id)).toEqual(cel(before, id))
      expect(cel(accepted, second.id)?.image).toBeDefined()
      await request('컷 2 · 다시 그리기')
      await expect(page.getByRole('slider', { name: '후보와 작업본 비교' })).toBeVisible()
      await button('후보 버리기').click()
      await expect(button('후보 받기')).toBeHidden()
      expect((await frames.readDraft()).document).toEqual(accepted)

      await heads.nth(2).click()
      await button('잠금 해제').click()
      await button('지우개').click()
      await paint(2)
      await expect(heads.nth(2)).toHaveAttribute('title', /빈 컷/)
      await expect(button('마무리')).toBeEnabled()

      const failure = '시험용 마무리 확정 실패'
      await app.evaluate(({ ipcMain }, { channel, stageId, failure }) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get(channel)
        if (!original) throw new Error('확정 호출을 찾을 수 없습니다.')
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, (event, target: StageTarget, ...args: unknown[]) => {
          if (target.stageId !== stageId) return original(event, target, ...args)
          ipcMain.removeHandler(channel)
          ipcMain.handle(channel, original)
          return { ok: false, error: failure }
        })
      }, { channel: STAGE_IPC.confirm, stageId: EFFECT_FINISH_STAGE, failure })
      const acceptChannel = RUN_IPC.accept
      await app.evaluate(({ ipcMain }, channel) => {
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...args: unknown[]) => unknown> })._invokeHandlers
        const original = handlers.get(channel)
        if (!original) throw new Error('수락 호출을 찾을 수 없습니다.')
        const counted = Object.assign((...args: unknown[]) => {
          counted.calls++
          return original(...args)
        }, { calls: 0 })
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, counted)
      }, acceptChannel)
      const accept = await pauseIpc(app, acceptChannel, { before: true })
      try {
        await page.locator('.ws-next').and(button('마무리')).click()
        await accept.wait(20_000)
        await expect(button('마무리 받기')).toBeDisabled()
        // Invoke the manual action even though React has already disabled the button.
        await button('마무리 받기').evaluate(async (element) => {
          const key = Object.keys(element).find((name) => name.startsWith('__reactProps$'))
          if (!key) throw new Error('직접 받기 핸들러를 찾을 수 없습니다.')
          const { onClick } = (element as unknown as Record<string, { onClick(): Promise<void> }>)[key]
          await onClick()
        })
      } finally {
        await accept.resume()
      }
      await expect(page.getByText('마무리 실패', { exact: true })).toBeVisible()
      await expect(page.getByText(failure, { exact: true })).toBeVisible()
      expect(await finish.listVersions()).toEqual([])
      await button('마무리 다시').click()
      await expect(button('게임에 보내기')).toBeEnabled({ timeout: 20_000 })
      expect(await frames.listVersions()).toEqual([1])
      expect(await finish.listVersions()).toEqual([1])
      const calls = await app.evaluate(({ ipcMain }, channel) =>
        (ipcMain as unknown as { _invokeHandlers: Map<string, { calls: number }> })._invokeHandlers.get(channel)?.calls,
        acceptChannel)
      expect(calls).toBe(1)
      const finished = (await finish.readVersion(1)).document
      expect(finished.frames).toEqual(accepted.frames)
      const transparent = await renderFrame(finished, asset, third.id, PREVIEW_KINDS, true)
      expect(transparent.data.some((value, index) => index % 4 === 3 && value !== 0)).toBe(false)
      await button('게임에 보내기').click()
      await expect(page.getByText('4컷 · 한 바퀴 480ms', { exact: true })).toBeVisible()
      await expect(page.getByLabel('검사 기준 게임')).toHaveValue('z-linked')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('이전 프레임 판의 마무리 결과를 버리고 fx 레이어를 고친 뒤 새 판으로 마무리한다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w81-effects-stale-'))
  try {
    const root = join(temp, 'library')
    await createLibrary(root, '이전 마무리 시험')
    const name = '번지는 빛'
    const color = '#7ab8ff'
    const { asset } = await createKindAsset({
      root, name, request: '빛이 번진다', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 3, durationMs: 120, loop: true } }
    })
    const image = blankImage(16, 16)
    setPixel(image, 7, 7, color)
    const first = new StageStore<PixelDocument>(asset, '02-pixel')
    const ref = await asset.blobs.put(encodePng(image), 'png')
    await first.createDraft(pixelDocument(16, 16, [color], ref), 'human')
    await first.commitVersion('human')
    const target = { root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
    const finishTarget = { ...target, stageId: EFFECT_FINISH_STAGE }
    const frames = new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE)
    const finish = new StageStore<PixelDocument>(asset, EFFECT_FINISH_STAGE)
    await prepareEffectWorkspace(target)
    const editor = await EditorSession.open(root, target.assetId, target.stageId)
    const fxId = await editor.act({ type: 'addLayer', kind: 'fx', name: '잔광' })
    if (!fxId) throw new Error('잔광 레이어가 없습니다.')
    const doc = await editor.document()
    const pixelId = doc.layers.find(({ kind }) => kind === 'pixel')?.id
    if (!pixelId) throw new Error('기준 그림 레이어가 없습니다.')
    const cut = doc.frames[1]
    await editor.act({ type: 'setLayerVisible', layerId: pixelId, visible: false })
    await frames.commitVersion('human')

    const user = join(temp, 'user')
    await mkdir(user)
    await writeFile(join(user, 'stage-settings.json'), JSON.stringify({ workspace: true }))
    const app = await electron.launch({ args: ['.', `--user-data-dir=${user}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (label: string) => page.getByRole('button', { name: label, exact: true })
      const started = await page.evaluate(async (target) => {
        const opened = await window.aixelStages.openStage(target)
        if (!opened.ok || !opened.stage.draft) throw new Error('마무리 작업본이 없습니다.')
        return window.aixelRuns.startRun({
          target, worker: { type: 'app', job: 'script', name: '마무리' },
          task: { kind: 'stage', effectWorkspaceFinish: true }, seenDraftHash: opened.stage.draft.documentHash
        })
      }, finishTarget)
      if (!started.ok) throw new Error(started.error)
      const findRun = () => page.evaluate(async ({ root, assetId, runId }) =>
        (await window.aixelRuns.assetRuns(root, assetId)).find((run) => run.runId === runId),
        { root, assetId: target.assetId, runId: started.run.runId })
      await expect.poll(findRun).toMatchObject({ state: 'done', decision: 'waiting' })
      await editor.act({ type: 'setDuration', frameId: cut.id, ms: 160 })
      await frames.commitVersion('human')

      await button(name).click()
      const legacyFrames = page.locator('.strip-box[title="프레임"]')
      await expect(page.locator('.ws').or(legacyFrames).first()).toBeVisible()
      if (await legacyFrames.isVisible()) await legacyFrames.click()
      const discard = button('마무리 결과 버리기')
      await expect(discard).toBeEnabled()
      expect(await finish.listVersions()).toEqual([])
      await discard.click()
      await expect.poll(findRun).toMatchObject({ decision: 'discarded' })

      await page.locator('.wt-cut').nth(1).click()
      const hit = page.locator('.ed-hit')
      await expect(hit).toBeVisible()
      await expect(button('fx.잔광')).toHaveAttribute('aria-pressed', 'true')
      await hit.click()
      const layerCel = async (id: string) => {
        const layer = (await frames.readDraft()).document.layers.find((layer) => layer.id === id)
        return layer?.kind === 'pixel' || layer?.kind === 'fx' ? layer.cels[cut.id]?.image : undefined
      }
      await expect.poll(() => layerCel(fxId)).toBeDefined()
      const paintedFx = await layerCel(fxId)
      expect(await layerCel(pixelId)).toBeUndefined()

      await editor.act({ type: 'setLayerVisible', layerId: pixelId, visible: true })
      const layerName = doc.layers.find(({ id }) => id === pixelId)?.name
      if (!layerName) throw new Error('기준 그림 레이어 이름이 없습니다.')
      const pixelRow = button(layerName)
      await pixelRow.click()
      await expect(pixelRow).toHaveAttribute('aria-pressed', 'true')
      await hit.click({ position: { x: 30, y: 30 } })
      await expect.poll(() => layerCel(pixelId)).toBeDefined()
      expect(await layerCel(fxId)).toEqual(paintedFx)

      await page.locator('.ws-next').and(button('마무리')).click()
      await expect(button('게임에 보내기')).toBeEnabled({ timeout: 20_000 })
      expect(await frames.listVersions()).toEqual([1, 2, 3])
      expect(await finish.listVersions()).toEqual([1])
      expect((await finish.readVersion(1)).inputs).toEqual(expect.arrayContaining([
        expect.objectContaining({ stageId: EFFECT_FRAMES_STAGE, version: 3 })
      ]))
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
