import { _electron as electron, expect, test } from '@playwright/test'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLibrary } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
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
    const { asset } = await createKindAsset({
      root, name: '푸른 불씨', request: '푸른 불씨가 번진다', gameId: null,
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
      await expect(page.locator('.ws-next')).toBeDisabled()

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
      const accept = await pauseIpc(app, RUN_IPC.accept, { before: true })
      try {
        await button('마무리').click()
        await accept.wait(20_000)
        await expect(button('마무리 받기')).toBeDisabled()
        await button('마무리 받기').evaluate((element: HTMLButtonElement) => element.click())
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
      expect((await finish.readVersion(1)).document.frames).toEqual(accepted.frames)
      await button('게임에 보내기').click()
      await expect(page.getByText('4컷 · 한 바퀴 480ms', { exact: true })).toBeVisible()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
