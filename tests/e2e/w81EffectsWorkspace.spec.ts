import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PNG } from 'pngjs'
import { prepareEffectWorkspace } from '../../src/core/effectFrames'
import { previewPath, readPreview } from '../../src/core/effectPreview'
import type { ExportJson } from '../../src/core/exportBundle'
import { sha256 } from '../../src/core/hash'
import type { LayeredEffectJson } from '../../src/shared/layered/types'
import { writeJsonAtomic } from '../../src/core/fsx'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { createMotion } from '../../src/core/stages/motions'
import { colors, layeredEffect, magicCircle } from '../fixtures/layeredEffects'
import { openNewAsset, pickMethod } from './newAsset'
import { createLibrary, libraryPaths } from '../../src/core/library'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { EditorSession } from '../../src/main/editorService'
import { EFFECT_EDITOR_IPC } from '../../src/shared/effects/editor'
import { EFFECT_STAGE_IPC } from '../../src/shared/effectStage'
import { EFFECT_FINISH_STAGE, EFFECT_FRAMES_STAGE } from '../../src/shared/kinds'
import { RUN_IPC } from '../../src/shared/runs'
import { STAGE_IPC, type StageTarget } from '../../src/shared/stages'
import { pauseIpc } from './taskFixture'
import { requirePrereqs } from './prereqs'
import { pauseClock } from './pausedClock'

requirePrereqs('python')

async function captureWorkspace(page: Page, name: string): Promise<void> {
  const shots = process.env.W82_I7B_SHOTS
  if (shots) await page.screenshot({ path: join(shots, `i7b-${name}.png`) })
}

async function expectFits(page: Page, selector: string): Promise<void> {
  expect(await page.locator(selector).evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true)
  expect(await page.locator('.ws').evaluate((node) => node.getBoundingClientRect().bottom <= innerHeight)).toBe(true)
}

async function sendEffect(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: '게임에 보내기', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: `게임에 보내기 · ${name}` })
  await dialog.getByLabel('받는 게임').selectOption('w81-d4')
  await dialog.getByRole('button', { name: '게임에 보내기', exact: true }).click()
  await expect(dialog.getByRole('button', { name: '보냄', exact: true })).toBeVisible()
}

async function readEffectBundle(bundle: string, assetId: string, name: string, profile: ExportJson['profile']): Promise<LayeredEffectJson> {
  const manifest = JSON.parse(await readFile(join(bundle, 'export.json'), 'utf8')) as ExportJson
  const effect = JSON.parse(await readFile(join(bundle, 'effect.json'), 'utf8')) as LayeredEffectJson
  expect(manifest).toMatchObject({ assetId, kind: 'effect', name, exportVersion: 1, profile })
  expect(effect).toMatchObject({ version: 2, name })
  const sheets = effect.layers.flatMap((row) => row.style === 'sheet' ? [row.sheet.file] : [])
  expect(Object.keys(manifest.files).sort()).toEqual(['asset.json', 'effect.json', ...sheets].sort())
  for (const [file, hash] of Object.entries(manifest.files)) expect(sha256(await readFile(join(bundle, file)))).toBe(hash)
  return effect
}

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
    await writeFile(join(user, 'stage-settings.json'), JSON.stringify({
      defaultTool: 'codex', agyDraw: false, pythonPath: process.env.AIXEL_TEST_PYTHON
    }))
    const rowLog = join(temp, 'rows.json')
    const failRun = join(temp, 'fail-codex')
    await writeFile(join(bin, 'codex'), [
      '#!/bin/sh',
      'printf \'%s\\n\' "$@" | grep -Fxq \'model_reasoning_effort="high"\' || exit 1',
      'if [ -f "$W89_FAIL_RUN" ]; then exit 1; fi',
      'mkdir -p out',
      '"$AIXEL_TEST_PYTHON" - <<\'PYTHON\'',
      'import json, os',
      'from pathlib import Path',
      'from PIL import Image',
      'cuts = json.loads(Path("job.json").read_text())["cuts"]',
      'Path(os.environ["W82_CUT_ROWS"]).write_text(json.dumps([line for line in Path("prompt.txt").read_text().splitlines() if line.startswith("- out/cut-")]))',
      'for cut in cuts:',
      '    Image.open("base.png").save(f"out/cut-{cut[\'number\']}.png")',
      'PYTHON',
      'printf \'%s\\n\' \'{"type":"turn.completed"}\''
    ].join('\n') + '\n', { mode: 0o755 })
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${user}`],
      env: { ...process.env, AIXEL_LIBRARY: root, W82_CUT_ROWS: rowLog, W89_FAIL_RUN: failRun, PATH: `${bin}:${process.env.PATH ?? ''}` }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 760 })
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
      await button('이음새 보기').click()
      await expect(page.getByRole('img', { name: '첫 컷 겹쳐 보기' })).toBeVisible()
      await pauseClock(page)
      await button('재생').click()
      const playback = page.locator('.ws-state')
      await expect(playback).toHaveText('재생 중 · 컷 3')
      // 컷 하나가 120ms. 프레임(16ms) 단위로 나아가므로 경계가 아니라 컷 가운데에서 본다.
      await page.clock.runFor(60)
      await expect(playback).toHaveText('재생 중 · 컷 3')
      for (const cut of [4, 1, 2]) {
        await page.clock.runFor(120)
        await expect(playback).toHaveText(`재생 중 · 컷 ${cut}`)
      }
      await button('멈춤').click()
      await page.clock.resume()
      await expect(page.getByRole('img', { name: '첫 컷 겹쳐 보기' })).toBeVisible()
      await button('이음새 보기').click()
      await expect(page.getByRole('img', { name: '첫 컷 겹쳐 보기' })).toHaveCount(0)
      await expectFits(page, '.ws-bar-tools')
      // 시간표 끝의 손잡이: 눌러 적고, 끌어 줄인다.
      const count = button('컷 수 바꾸기')
      const pull = async (columns: number) => {
        await expect(count).not.toHaveAttribute('aria-disabled')
        const box = (await count.boundingBox())!
        const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        await page.mouse.move(at.x, at.y)
        await page.mouse.down()
        await page.mouse.move(at.x + columns, at.y, { steps: 6 })
      }
      await heads.nth(3).click()
      await button('잠금').click()
      await count.click()
      const typed = page.getByRole('spinbutton', { name: '전체 컷 수' })
      await typed.fill('3')
      await expect(page.locator('.fx-count-tag [role=status]')).toHaveText('잠긴 컷은 지울 수 없습니다.')
      await typed.press('Enter')
      await expect(typed).toBeVisible()
      await typed.press('Escape')
      await expect(heads).toHaveCount(4)
      await button('잠금 해제').click()
      // 늘리면 그림 요청과 AI만 묻는다.
      await pull(120)
      await expect(page.locator('.fx-count-tag')).toContainText('뒤에 2컷 더하기')
      await page.mouse.up()
      const more = page.getByRole('dialog', { name: '추가 컷 요청' })
      await expect(more).toContainText('뒤에 추가할 2컷')
      await expect(more.getByRole('spinbutton')).toHaveCount(0)
      await more.getByRole('button', { name: '닫기' }).click()
      await pull(-150)
      await expect(page.locator('.fx-count-tag')).toContainText('끝의 빈 컷 1장 지우기')
      await page.keyboard.press('Escape')
      await page.mouse.up()
      await expect(heads).toHaveCount(4)
      await pull(-150)
      await page.mouse.up()
      await expect(heads).toHaveCount(3)
      expect((await frames.readDraft()).document.effectCutCount).toBe(3)
      await button('되돌리기').click()
      await expect(heads).toHaveCount(4)
      // W111: 앞 컷을 90° 돌려 넣고 한 번에 되돌린다. 첫 컷과 앞 컷이 빈 컷에서는 막힌다.
      const turn = button('앞 컷을 90° 돌려 넣기')
      await heads.nth(2).click()
      await expect(turn).toBeDisabled()
      await heads.nth(1).click()
      await turn.click()
      const turnedCels = async () => {
        const { document } = await frames.readDraft()
        const [layer] = document.layers
        return layer.kind === 'pixel' ? document.frames.map(({ id }) => !!layer.cels[id]) : []
      }
      await expect.poll(turnedCels).toEqual([true, true, false, false])
      await expect(button('되돌리기')).toBeEnabled()
      await button('되돌리기').click()
      await expect.poll(turnedCels).toEqual([true, false, false, false])
      const initial = await frames.readDraft()
      const [left, second, third, right] = initial.document.frames
      expect(initial.document.effectCuts).toMatchObject({
        [left.id]: { key: true, locked: true }, [right.id]: { key: true, locked: false }
      })
      await expect(button('사이 컷 요청')).toBeDisabled()
      await expect(page.locator('.ws-next')).toBeEnabled()

      const paint = async (n: number) => {
        await heads.nth(n).click()
        await expect(heads.nth(n)).toHaveAttribute('aria-pressed', 'true')
        await page.locator('.ed-hit').click()
      }
      await paint(3)
      await expect(button('사이 컷 요청')).toBeEnabled()
      const onion = button('앞 컷 겹치기')
      await onion.click()
      await expect(onion).toHaveAttribute('aria-pressed', 'true')
      await expect(page.locator('.fx-ghost')).toHaveCount(1)
      const playbackHead = page.locator('.ws-rows-head')
      const editHeader = await playbackHead.boundingBox()
      const editCanvas = await page.locator('.ws-canvas').boundingBox()
      await captureWorkspace(page, 'picture-edit')
      await button('재생').click()
      await expect(page.locator('.ws-state')).toHaveText(/재생 중 · 컷 \d+/)
      await expect(onion).toBeDisabled()
      await expect(page.locator('.fx-ghost')).toHaveCount(0)
      expect(await playbackHead.boundingBox()).toEqual(editHeader)
      expect(await page.locator('.ws-canvas').boundingBox()).toEqual(editCanvas)
      await captureWorkspace(page, 'picture-play')
      await button('멈춤').click()
      await expect(heads.nth(3)).toHaveAttribute('aria-pressed', 'true')
      await expect(onion).toHaveAttribute('aria-pressed', 'true')
      await onion.click()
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
      const previousViewport = page.viewportSize()!
      const tools = page.locator('.ws-bar-tools')
      for (const height of [760, 800]) {
        await page.setViewportSize({ width: 1280, height })
        await expect.poll(() => tools.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)
        await tools.getByRole('button', { name: '후보 받기', exact: true }).click({ trial: true })
        await tools.getByRole('button', { name: '후보 버리기', exact: true }).click({ trial: true })
      }
      await page.setViewportSize(previousViewport)
      await button('후보 받기').click()
      await expect(button('후보 받기')).toBeHidden()
      const accepted = (await frames.readDraft()).document
      expect(accepted.frames).toEqual(before.frames)
      expect(accepted.effectCuts).toEqual(before.effectCuts)
      const cel = (doc: PixelDocument, id: string) => doc.layers[0].kind === 'pixel' ? doc.layers[0].cels[id] : undefined
      for (const { id } of [left, third, right]) expect(cel(accepted, id)).toEqual(cel(before, id))
      expect(cel(accepted, second.id)?.image).toBeDefined()
      await writeFile(failRun, '')
      const generic = await page.evaluate(async (target) => {
        const read = await window.aixelStages.readStage(target)
        if (!read.ok || !read.stage.draft) throw new Error('작업본이 없습니다.')
        const worker = { type: 'cli' as const, choice: { tool: 'codex' as const, account: null, model: null, effort: 'medium' as const } }
        return window.aixelRuns.startRun({ target, worker, seenDraftHash: read.stage.draft.documentHash, task: { kind: 'stage' } })
      }, target)
      if (!generic.ok) throw new Error(generic.error)
      const frameRuns = () => page.evaluate(async (target) => (await window.aixelRuns.assetRuns(target.root, target.assetId))
        .filter((run) => run.target.stageId === target.stageId), target)
      await expect.poll(async () => (await frameRuns()).find((run) => run.runId === generic.run.runId)?.state).toBe('failed')
      await rm(failRun)
      await request('컷 2 · 다시 그리기')
      await writeFile(failRun, '')
      expect(await page.evaluate(({ root, runId }) => window.aixelErrors.retry(root, runId),
        { root, runId: generic.run.runId })).toEqual({ ok: true })
      await expect.poll(async () => (await frameRuns())[0]).toMatchObject({ state: 'failed', task: { kind: 'stage' } })
      await rm(failRun)
      await expect(page.locator('.ws-state')).toHaveText('실행 실패')
      await expect(button('후보 받기')).toBeHidden()
      await expect(page.getByRole('slider', { name: '후보와 작업본 비교' })).toBeHidden()
      expect((await frames.readDraft()).document).toEqual(accepted)

      await heads.nth(2).click()
      await button('잠금 해제').click()
      await expect(button('잠금')).toBeEnabled()
      await button('지우개').click()
      await paint(2)
      await expect(heads.nth(2)).toHaveAttribute('title', /빈 컷/)
      await expect(button('마무리')).toBeEnabled()

      const beforeExtension = (await frames.readDraft()).document
      const extend = async () => {
        await count.press('ArrowRight')
        await typed.fill('6')
        await typed.press('Enter')
        const dialog = page.getByRole('dialog', { name: '추가 컷 요청' })
        await expect(dialog.getByText('뒤에 추가할 2컷의 그림을 요청합니다.')).toBeVisible()
        await dialog.getByRole('button', { name: '그리기 요청' }).click()
        await expect(button('후보 받기')).toBeEnabled({ timeout: 20_000 })
        expect(JSON.parse(await readFile(rowLog, 'utf8'))).toEqual([
          expect.stringContaining('out/cut-1.png · 5번 컷(480ms부터 120ms 동안)'),
          expect.stringContaining('out/cut-2.png · 6번 컷(600ms부터 120ms 동안)')
        ])
        expect((await frames.readDraft()).document).toEqual(beforeExtension)
      }
      await extend()
      await button('후보 버리기').click()
      await expect(button('후보 받기')).toBeHidden()
      expect((await frames.readDraft()).document).toEqual(beforeExtension)
      await extend()
      await button('후보 받기').click()
      await expect(heads).toHaveCount(6)
      const extended = (await frames.readDraft()).document
      expect(extended.effectCutCount).toBe(6)
      expect(extended.frames.slice(0, 4)).toEqual(beforeExtension.frames)
      expect(extended.effectCuts).toEqual(beforeExtension.effectCuts)
      for (const { id } of beforeExtension.frames) expect(cel(extended, id)).toEqual(cel(beforeExtension, id))
      for (const { id } of extended.frames.slice(4)) expect(cel(extended, id)?.image).toBeDefined()
      await pull(-150)
      await expect(page.locator('.fx-count-tag [role=status]')).toHaveText('그림이 있는 컷은 지울 수 없습니다.')
      await page.mouse.up()
      await expect(heads).toHaveCount(6)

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
      expect(finished.frames).toEqual(extended.frames)
      const transparent = await renderFrame(finished, asset, third.id, PREVIEW_KINDS, true)
      expect(transparent.data.some((value, index) => index % 4 === 3 && value !== 0)).toBe(false)
      await button('게임에 보내기').click()
      await expect(page.getByText('6컷 · 한 바퀴 720ms', { exact: true })).toBeVisible()
      await expect(page.getByLabel('받는 게임')).toHaveValue('z-linked')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

// W85 (옛 m33bStage 「캐릭터 위」 무대): 이음새를 켠 채 첫 컷 겹침만 끄고, 「캐릭터 참고」 줄을 고르면 위 줄에서 공격자 · 시작 컷 ·
// 보는 쪽을 골라 preview.json에 남긴다. 재생 속도에 0.25배. 누르고 재생해도 자리는 그대로.
test('W85: 그림 이펙트에서 첫 컷 겹침만 끄고, 캐릭터 참고의 공격자 · 시작 컷 · 보는 쪽을 골라 남긴다', async () => {
  test.setTimeout(90_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w85-fx-stage-'))
  const shot = async (page: Page, name: string): Promise<void> => {
    if (process.env.AIXEL_E2E_SHOTS) await page.screenshot({ path: join(process.env.AIXEL_E2E_SHOTS, `${name}.png`) })
  }
  try {
    const root = join(temp, 'library')
    const lib = await createLibrary(root, '캐릭터 참고 시험')
    const name = '푸른 불꽃'
    const { asset } = await createKindAsset({ root, name, request: '불꽃이 번진다', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 4, durationMs: 100, loop: true } } })
    const spark = blankImage(16, 16)
    for (let y = 6; y < 10; y++) for (let x = 6; x < 10; x++) setPixel(spark, x, y, '#7ab8ff')
    const first = new StageStore<PixelDocument>(asset, '02-pixel')
    await first.createDraft(pixelDocument(16, 16, ['#7ab8ff', '#ffffff'], await asset.blobs.put(encodePng(spark), 'png')), 'human')
    await first.commitVersion('human')
    await writeJsonAtomic(previewPath(asset), { version: 1, speed: 0.5 })

    // 캐릭터 「인형」: 동작 「휘두르기」 세 컷, 컷마다 한 칸씩 옆으로.
    const hero = blankImage(16, 16)
    for (let y = 4; y < 14; y++) for (let x = 5; x < 11; x++) setPixel(hero, x, y, '#333344')
    const png = join(temp, 'hero.png')
    await writeFile(png, encodePng(hero))
    const { assetId: heroId } = await importPicture(lib, png, { name: '인형', palette: ['#333344', '#cc3333'] })
    const heroAsset = await openAsset(lib, heroId)
    await new StageStore<PixelDocument>(heroAsset, '04-touch').commitVersion('human')
    const { stageId } = await createMotion({ root, assetId: heroId }, { name: '휘두르기', description: '휘두릅니다', frameCount: 3, loop: false })
    const base = (await new StageStore<PixelDocument>(heroAsset, '04-touch').latestVersion())!.document
    const cut1 = base.frames[0].id
    await new StageStore<PixelDocument>(heroAsset, stageId).createDraft({
      ...base,
      frames: [{ id: cut1, durationMs: 120 }, { id: 'm2', durationMs: 120 }, { id: 'm3', durationMs: 160 }],
      layers: base.layers.map((l) => 'cels' in l ? { ...l, cels: { ...l.cels, m2: { ...l.cels[cut1], x: 1 }, m3: { ...l.cels[cut1], x: 2 } } } : l)
    }, 'human')

    const { assetId: secondId } = await importPicture(lib, png, { name: '후위 인형', palette: ['#333344', '#cc3333'] })
    const second = await openAsset(lib, secondId)
    await new StageStore<PixelDocument>(second, '04-touch').commitVersion('human')
    const { stageId: secondMotion } = await createMotion({ root, assetId: secondId }, { name: '걷기', description: '걷습니다', frameCount: 2, loop: false })
    const secondBase = (await new StageStore<PixelDocument>(second, '04-touch').latestVersion())!.document
    await new StageStore<PixelDocument>(second, secondMotion).createDraft({
      ...secondBase, frames: [...secondBase.frames, { id: 'm2', durationMs: 100 }]
    }, 'human')

    const user = join(temp, 'user')
    await mkdir(user)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${user}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 760 })
      const button = (label: string) => page.getByRole('button', { name: label, exact: true })
      const open = async () => {
        await button(name).click()
        const legacyFrames = page.locator('.strip-box[title="프레임"]')
        await expect(page.locator('.ws').or(legacyFrames).first()).toBeVisible()
        if (await legacyFrames.isVisible()) await legacyFrames.click()
        await expect(page.locator('.wt-cut')).toHaveCount(4)
      }
      await open()
      const speed = page.getByLabel('재생 속도')
      await expect(speed).toHaveValue('0.5')
      const places = () => Promise.all(['.ws-canvas', '.ws-rows', '.ws-tools', '.wt-speed'].map((sel) => page.locator(sel).first().boundingBox()))

      // 이음새: 첫 컷 겹침은 이음새를 볼 때만 고를 수 있고, 꺼도 이음새 순서(3 · 4 · 1 · 2)는 그대로.
      const ghost = page.getByRole('img', { name: '첫 컷 겹쳐 보기' })
      const ghostButton = button('첫 컷 겹쳐 보기')
      await expect(ghostButton).toHaveAttribute('aria-disabled', 'true')
      const before = await places()
      await button('이음새 보기').click()
      await expect(ghost).toBeVisible()
      await expect(ghostButton).toHaveAttribute('aria-pressed', 'true')
      await ghostButton.click()
      await expect(ghost).toHaveCount(0)
      await expect(ghostButton).toHaveAttribute('aria-pressed', 'false')
      await expect(button('이음새 보기')).toHaveAttribute('aria-pressed', 'true')
      await shot(page, 'w85-seam-ghost-off')
      expect(await places()).toEqual(before)
      await ghostButton.click()
      await expect(ghost).toBeVisible()
      await button('이음새 보기').click()
      await expect(ghost).toHaveCount(0)
      await expect(ghostButton).toHaveAttribute('aria-disabled', 'true')

      // 캐릭터 참고: 줄을 고르면 위 줄에 공격자 · 시작 컷 · 보는 쪽.
      const row = page.locator('.ws-row', { has: page.locator('.wt-row-name', { hasText: '캐릭터 참고' }) })
      const note = row.locator('.wt-row-note')
      await expect(note).toHaveAttribute('title', '인형 · 시작 컷 1 · 오른쪽')
      await expect(page.getByLabel('공격자')).toHaveCount(0)
      await row.locator('.wt-row-name').click()
      const attacker = page.getByLabel('공격자')
      await expect(attacker).toHaveValue(`${heroId}/${stageId}`)
      await expect(attacker.locator('option')).toHaveText(['인형 · 휘두르기', '후위 인형 · 걷기'])
      const character = page.getByRole('img', { name: '캐릭터 참고' })
      await expect(character).toBeVisible()
      const startSrc = await character.getAttribute('src')
      const start = page.getByLabel('시작 컷')
      await expect(start.locator('option')).toHaveText(['시작 컷 1', '시작 컷 2', '시작 컷 3'])
      await start.selectOption('2')
      await expect(note).toHaveAttribute('title', '인형 · 시작 컷 2 · 오른쪽')
      await expect.poll(() => character.getAttribute('src')).not.toBe(startSrc)
      const facing = page.getByRole('group', { name: '보는 쪽' })
      await facing.getByRole('button', { name: '왼쪽', exact: true }).click()
      await expect(facing.getByRole('button', { name: '왼쪽', exact: true })).toHaveAttribute('aria-pressed', 'true')
      await expect(note).toHaveAttribute('title', '인형 · 시작 컷 2 · 왼쪽')
      await expect(character).toHaveCSS('transform', 'matrix(-1, 0, 0, 1, 0, 0)')
      await speed.selectOption('0.25')
      await expect(speed).toHaveValue('0.25')
      await shot(page, 'w85-character-reference')
      await expectFits(page, '.ws-bar-tools')
      expect(await places()).toEqual(before)

      // 0.25배: 100ms 컷 하나가 400ms.
      await pauseClock(page)
      await button('재생').click()
      await expect(page.locator('.ws-state')).toHaveText('재생 중 · 컷 1')
      await page.clock.runFor(300)
      await expect(page.locator('.ws-state')).toHaveText('재생 중 · 컷 1')
      await page.clock.runFor(150)
      await expect(page.locator('.ws-state')).toHaveText('재생 중 · 컷 2')
      expect(await places()).toEqual(before)
      await button('멈춤').click()
      await page.clock.resume()

      // 고른 값은 옛 무대와 같은 preview.json에 남고, 다시 열어도 그대로.
      await expect.poll(async () => readPreview(root, asset.meta.assetId))
        .toMatchObject({ attacker: { assetId: heroId, motion: stageId }, startCut: 2, facing: 'left', speed: 0.25 })
      await page.reload()
      await open()
      await expect(note).toHaveAttribute('title', '인형 · 시작 컷 2 · 왼쪽')
      await expect(speed).toHaveValue('0.25')
      await speed.selectOption('2')
      await expect.poll(async () => JSON.parse(await readFile(previewPath(asset), 'utf8')))
        .toMatchObject({ version: 1, speed: 1, timelineSpeed: 2 })
      await page.reload()
      await open()
      await expect(speed).toHaveValue('2')
      await expect(note).toHaveAttribute('title', '인형 · 시작 컷 2 · 왼쪽')
      await row.locator('.wt-row-name').click()
      await expect(character).toBeVisible()

      const motionRead = await pauseIpc(app, EFFECT_STAGE_IPC.motion, { before: true })
      try {
        await attacker.selectOption(`${secondId}/${secondMotion}`)
        await motionRead.wait()
        await expect(attacker).toHaveValue(`${secondId}/${secondMotion}`)
        await expect(start).toBeDisabled()
        await expect(start.locator('option')).toHaveText(['시작 컷 1'])
        await expect(character).toHaveCount(0)
        await facing.getByRole('button', { name: '오른쪽', exact: true }).click()
        await expect.poll(async () => readPreview(root, asset.meta.assetId)).toMatchObject({
          attacker: { assetId: secondId, motion: secondMotion }, startCut: 1, facing: 'right', speed: 1, timelineSpeed: 2
        })
      } finally {
        await motionRead.resume()
      }
      await expect(note).toHaveAttribute('title', '후위 인형 · 시작 컷 1 · 오른쪽')
      await expect(start.locator('option')).toHaveText(['시작 컷 1', '시작 컷 2'])
      await speed.selectOption('1')
      await expect.poll(async () => (await readPreview(root, asset.meta.assetId)).timelineSpeed).toBeUndefined()
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('숨긴 레이어에 그림이 있는 마지막 컷을 표시하고 삭제를 막는다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w82-hidden-cut-'))
  try {
    const root = join(temp, 'library')
    await createLibrary(root, '숨긴 컷 시험')
    const name = '숨은 불씨'
    const { asset } = await createKindAsset({
      root, name, request: '불씨가 번진다', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 2, durationMs: 120, loop: true } }
    })
    const image = blankImage(16, 16)
    setPixel(image, 7, 7, '#7ab8ff')
    const first = new StageStore<PixelDocument>(asset, '02-pixel')
    const ref = await asset.blobs.put(encodePng(image), 'png')
    await first.createDraft(pixelDocument(16, 16, ['#7ab8ff'], ref), 'human')
    await first.commitVersion('human')
    const target = { root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
    await prepareEffectWorkspace(target)
    const frames = new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE)
    const draft = await frames.readDraft()
    const doc = draft.document
    const [left, right] = doc.frames
    const pixel = doc.layers.find((layer) => layer.kind === 'pixel' && layer.cels[left.id])
    if (pixel?.kind !== 'pixel') throw new Error('기준 그림 레이어가 없습니다.')
    const hidden = { ...pixel, id: 'hidden', name: '숨긴 그림', visible: false, cels: { [right.id]: pixel.cels[left.id] } }
    await frames.replaceDraft({ ...doc, layers: [...doc.layers, hidden] }, 'human', draft.origin!, draft)

    const user = join(temp, 'user')
    await mkdir(user)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${user}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name, exact: true }).click()
      const legacyFrames = page.locator('.strip-box[title="프레임"]')
      await expect(page.locator('.ws').or(legacyFrames).first()).toBeVisible()
      if (await legacyFrames.isVisible()) await legacyFrames.click()
      const cut = page.locator('.wt-cut').nth(1)
      await expect(cut).toHaveAttribute('title', '미리보기에 숨겨진 그림')
      await cut.click()
      await expect(page.locator('.ws-state')).toContainText('미리보기에 숨겨진 그림')
      await expect(page.getByRole('img', { name: '빈 컷', exact: true })).toHaveCount(0)

      await page.getByRole('button', { name: '컷 수 바꾸기', exact: true }).click()
      const typed = page.getByRole('spinbutton', { name: '전체 컷 수' })
      await typed.fill('1')
      await expect(page.locator('.fx-count-tag [role=status]')).toHaveText('미리보기에 숨겨진 그림이 있는 컷은 지울 수 없습니다.')
      await typed.press('Enter')
      await typed.press('Escape')
      expect((await frames.readDraft()).document.frames).toEqual(doc.frames)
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
    const app = await electron.launch({ args: ['.', `--user-data-dir=${user}`], env: { ...process.env, AIXEL_LIBRARY: root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 760 })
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
      await editor.act({ type: 'deleteFrame', frameId: doc.frames[2].id })

      await button(name).click()
      const legacyFrames = page.locator('.strip-box[title="프레임"]')
      await expect(page.locator('.ws').or(legacyFrames).first()).toBeVisible()
      if (await legacyFrames.isVisible()) await legacyFrames.click()
      const discard = button('마무리 결과 버리기')
      await expect(discard).toBeEnabled()
      expect(await finish.listVersions()).toEqual([])
      await discard.click()
      await expect.poll(findRun).toMatchObject({ decision: 'discarded' })

      const cuts = page.locator('.wt-cut')
      await expect(cuts).toHaveCount(2)
      await button('+ 컷').click()
      await expect(cuts).toHaveCount(3)
      await expect(cuts.nth(2)).toHaveAttribute('aria-pressed', 'true')
      await expect(button('+ 컷')).toBeDisabled()
      expect((await frames.readDraft()).document.frames[2].id).not.toBe(doc.frames[2].id)

      await page.locator('.wt-cut').nth(1).click()
      const hit = page.locator('.ed-hit')
      await expect(hit).toBeVisible()
      await expect(button('fx.잔광')).toHaveAttribute('aria-pressed', 'true')
      const hitBox = (await hit.boundingBox())!
      await hit.click({ position: { x: hitBox.width * 4.5 / 16, y: hitBox.height * 5.5 / 16 } })
      const layerCel = async (id: string) => {
        const layer = (await frames.readDraft()).document.layers.find((layer) => layer.id === id)
        return layer?.kind === 'pixel' || layer?.kind === 'fx' ? layer.cels[cut.id]?.image : undefined
      }
      await expect.poll(() => layerCel(fxId)).toBeDefined()
      const paintedFx = await layerCel(fxId)
      expect(await layerCel(pixelId)).toBeUndefined()

      const prior = page.getByLabel('이전 판 비교')
      await prior.selectOption('2')
      const divider = page.getByRole('slider', { name: '이전 판과 작업본 비교' })
      await test.step('이전 판의 투명 칸에 현재 판의 픽셀이 비치지 않는다', async () => {
        await expect(divider).toBeVisible()
        const art = page.locator('.fx-preview-art')
        const sample = async () => {
          const { width, height, data } = PNG.sync.read(await art.screenshot({ scale: 'css' }))
          const x = Math.floor(width * 4.5 / 16)
          const y = Math.floor(height * 5.5 / 16)
          const colorAt = (column: number) => Array.from(data.subarray((y * width + column) * 4, (y * width + column) * 4 + 3))
          // The shared checkerboard repeats every 32 CSS pixels. Sample the same square away from the painted cell.
          return { cell: colorAt(x), checker: colorAt(x - 32) }
        }
        await divider.fill('0')
        const working = await sample()
        expect(working.cell).not.toEqual(working.checker)
        await divider.fill('50')
        const previous = await sample()
        expect.soft(previous.cell).toEqual(previous.checker)
      })
      await test.step('이전 판에 없는 새 컷은 비교 없음 상태를 표시한다', async () => {
        await cuts.nth(2).click()
        await expect(divider).toBeHidden()
        await expect.soft(page.getByText('이전 컷 없음', { exact: true })).toBeVisible({ timeout: 1500 })
        await expect.soft(prior).toBeHidden({ timeout: 1500 })
        await cuts.nth(1).click()
        await expect(divider).toBeVisible()
      })
      await prior.selectOption('')
      await button('+ 레이어').click()
      await expect(button('fx.이펙트')).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(async () => (await frames.readDraft()).document.layers.some(({ name }) => name === 'fx.이펙트')).toBe(true)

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

test('99ms 길이를 그대로 두면 저장하지 않고 실제 편집만 저장한다', async () => {
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w82-layer-length-'))
  try {
    const lib = await createLibrary(join(temp, 'library'), '레이어 길이 시험')
    const name = '짧은 문양'
    const assetId = await layeredEffect(lib, name, (put) => {
      const doc = magicCircle(put)
      return { ...doc, layers: doc.layers.map((layer) => {
        if (layer.id !== 'rune' || layer.body.kind !== 'frames' || !layer.play) return layer
        return { ...layer, speed: 1.5, play: { ...layer.play, lasts: 'once' },
          body: { ...layer.body, cuts: layer.body.cuts.slice(0, 3).map((cut) => ({ ...cut, durationMs: 50 })) } }
      }) }
    })
    const store = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-layers')
    const lasts = async () => (await store.readDraft()).document.layered!.layers.find(({ id }) => id === 'rune')!.play!.lasts
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      await page.getByRole('button', { name, exact: true }).click()
      const row = page.locator('.ws-row').filter({ has: page.locator('.wt-row-name', { hasText: '원 문양' }) })
      await row.locator('.wt-row-name').click()
      const length = page.getByRole('spinbutton', { name: '길이 ms' })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const repeat = (name: string) => page.getByRole('group', { name: '반복' }).getByRole('button', { name, exact: true })
      const move = row.locator('.wt-interval-move')
      const before = await store.readDraft()
      await row.locator('.wt-interval').hover()
      await expect(button('길이 직접 적기')).toHaveText('길이99ms')
      await expect(move).toHaveAttribute('aria-valuetext', '0ms부터 99ms')
      await button('길이 직접 적기').click()
      await expect(length).toBeFocused()
      await button('시작 지연 직접 적기').click()
      await expect(length).toHaveCount(0)
      await expect(repeat('한 번')).toHaveAttribute('aria-pressed', 'true')
      expect(await lasts()).toBe('once')
      await button('길이 직접 적기').click()
      await length.fill('100')
      await length.fill('99')
      await length.press('Enter')
      await expect(repeat('한 번')).toHaveAttribute('aria-pressed', 'true')
      await expect(move).toHaveAttribute('aria-valuetext', '0ms부터 99ms')
      const unchanged = await store.readDraft()
      expect(unchanged.document).toEqual(before.document)
      expect(unchanged.history.done).toEqual(before.history.done)

      await button('길이 직접 적기').click()
      await length.fill('100')
      await length.press('Enter')
      await expect(repeat('정한 시간')).toHaveAttribute('aria-pressed', 'true')
      await expect.poll(lasts).toEqual({ ms: 100 })
      await expect(move).toHaveAttribute('aria-valuetext', '0ms부터 198ms')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('레이어 이펙트에서 시간 막대를 저장하고 고른 컷만 칠하며 늦은 그림은 받지 않는다', async () => {
  test.setTimeout(60_000)
  registerBuiltinMethods()
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w81-layer-time-'))
  try {
    const lib = await createLibrary(join(temp, 'library'), '레이어 시험')
    const name = '시간표 마법진'
    const assetId = await layeredEffect(lib, name, (put) => {
      const doc = magicCircle(put)
      return { ...doc, layers: doc.layers.map((layer) => layer.id === 'rune' && layer.play
        ? { ...layer, play: { ...layer.play, lasts: 'cast' } }
        : layer) }
    })
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'w81-d4.json'), {
      schemaVersion: 1, gameId: 'w81-d4', version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      palette: colors, style: null, referenceHeight: 44, characters: [], items: []
    })
    const asset = await openAsset(lib, assetId)
    const target = { root: lib.root, assetId, stageId: '04-layers' }
    const store = new StageStore<PixelDocument>(asset, target.stageId)
    const layer = async () => (await store.readDraft()).document.layered!.layers.find(({ id }) => id === 'rune')!
    const user = join(temp, 'user')
    const bin = join(temp, 'bin')
    await Promise.all([mkdir(user), mkdir(bin)])
    await writeFile(join(user, 'stage-settings.json'), JSON.stringify({
      defaultTool: 'codex', agyDraw: false, pythonPath: process.env.AIXEL_TEST_PYTHON
    }))
    await writeFile(join(bin, 'codex'), [
      '#!/bin/sh', 'mkdir -p out', 'cp base.png out/cut-1.png',
      'printf \'%s\\n\' \'{"type":"item.completed","item":{"type":"agent_message","text":"그렸습니다"}}\'',
      'printf \'%s\\n\' \'{"type":"turn.completed"}\''
    ].join('\n') + '\n', { mode: 0o755 })
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${user}`], env: { ...process.env, AIXEL_LIBRARY: lib.root, PATH: `${bin}:${process.env.PATH ?? ''}` }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 760 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await button(name).click()
      const row = page.locator('.ws-row').filter({ has: page.locator('.wt-row-name', { hasText: '원 문양' }) })
      await row.locator('.wt-row-name').click()
      const scale = button('레이어 배율 직접 적기')
      await button('레이어 배율 손잡이').hover()
      await expect(scale).toHaveText('100%')
      await scale.click()
      await page.getByRole('spinbutton', { name: '레이어 배율 %' }).fill('150')
      await page.keyboard.press('Enter')
      await expect.poll(async () => (await layer()).scale).toBe(1.5)
      await button('장면 설정').click()
      const transparency = page.getByRole('spinbutton', { name: '캐릭터 투명도 %' })
      await expect(transparency).toHaveValue('0')
      await transparency.fill('35')
      await transparency.press('Enter')
      await expect.poll(async () => (await readPreview(lib.root, assetId)).characterOpacity).toBe(0.65)
      await page.reload()
      await button(name).click()
      await row.locator('.wt-row-name').click()
      await button('레이어 배율 손잡이').hover()
      await expect(scale).toHaveText('150%')
      await button('장면 설정').click()
      await expect(transparency).toHaveValue('35')
      await button('장면 설정').click()

      const move = row.locator('.wt-interval-move')
      const before = (await layer()).play!.delayMs
      const rev = (await store.readDraft()).history.done.length
      await expect(button('캐릭터 시전')).toBeVisible()
      await expect(row.locator('.wt-row-note')).toContainText((await layer()).play!.behind ? '캐릭터 뒤' : '캐릭터 앞')
      await move.focus()
      await expect(button('시작 지연 직접 적기')).toHaveText(`시작 지연${before}ms`)
      await expectFits(page, '.ws-bar-tools')
      const timeline = page.locator('.ws-rows')
      const timeHead = page.locator('.ws-rows-head')
      const editHead = await timeHead.boundingBox()
      await expect.poll(() => timeline.evaluate((node) => node.scrollTop)).toBeGreaterThan(0)
      await timeline.evaluate((node) => { node.scrollTop = 0 })
      expect(await timeHead.boundingBox()).toEqual(editHead)
      await captureWorkspace(page, 'layered')
      await move.scrollIntoViewIfNeeded()
      const drag = await move.boundingBox()
      if (!drag) throw new Error('시간 막대가 없습니다.')
      await expect(move).toHaveAttribute('aria-valuetext', '0ms부터 1440ms')
      await page.mouse.move(drag.x + 20, drag.y + drag.height / 2)
      await page.mouse.down()
      await page.mouse.move(drag.x + 120, drag.y + drag.height / 2, { steps: 6 })
      await expect(move).toHaveAttribute('aria-valuetext', '200ms부터 960ms')
      await page.mouse.up()
      await expect.poll(async () => (await layer()).play!.delayMs).toBe(before + 200)
      await expect(move).toHaveAttribute('aria-valuetext', '200ms부터 960ms')
      expect((await store.readDraft()).history.done.length).toBe(rev + 1)
      await button('되돌리기').click()
      await expect.poll(async () => (await layer()).play!.delayMs).toBe(before)
      await button('다시 하기').click()
      await expect.poll(async () => (await layer()).play!.delayMs).toBe(before + 200)

      const end = row.locator('.wt-interval-end')
      const edge = await end.boundingBox()
      if (!edge) throw new Error('시간 막대의 끝 손잡이가 없습니다.')
      await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2)
      await page.mouse.down()
      await page.mouse.move(edge.x + edge.width / 2 - 250, edge.y + edge.height / 2, { steps: 6 })
      await expect(end).toHaveAttribute('aria-valuetext', '200ms부터 480ms')
      await page.mouse.up()
      await expect.poll(async () => (await layer()).play!.lasts).toEqual({ ms: 460 })
      await expect(end).toHaveAttribute('aria-valuetext', '200ms부터 480ms')
      await button('되돌리기').click()
      await expect.poll(async () => (await layer()).play!.lasts).toBe('cast')

      await page.getByLabel('레이어 컷').selectOption('1')
      const beforePaint = (await layer()).body
      expect(beforePaint.kind).toBe('frames')
      await button('연필').click()
      await button(colors[1]).click()
      const paint = page.locator('canvas[aria-label="원 문양 · 컷 2 칠하기"]')
      await expect(paint).toHaveAttribute('aria-disabled', 'false')
      await paint.click()
      await expect.poll(async () => (await layer()).body).not.toEqual(beforePaint)
      const afterPaint = (await layer()).body
      if (beforePaint.kind !== 'frames' || afterPaint.kind !== 'frames') throw new Error('프레임 레이어가 없습니다.')
      expect(afterPaint.cuts.map(({ image }) => image.hash)).toEqual([
        beforePaint.cuts[0].image.hash, expect.not.stringMatching(beforePaint.cuts[1].image.hash),
        ...beforePaint.cuts.slice(2).map(({ image }) => image.hash)
      ])

      const progress = page.evaluate(() => new Promise<string>((resolve) => {
        const off = window.aixelStyles.onDesignJobs((jobs) => {
          if (!jobs[0]?.target) return
          off()
          resolve(jobs[0].progress)
        })
      }))
      const held = await pauseIpc(app, STAGE_IPC.requestLayerPictures)
      await button('고른 레이어 그림 요청').click()
      await page.getByLabel('레이어 그림 요청 글').fill('같은 룬으로 다시')
      await button('그림 요청').click()
      await held.wait(20_000)
      expect(await progress).toBe('겹 그림 그리는 중')
      const beforeSide = (await layer()).play!.behind
      // 줄 이름을 캐릭터 시전 줄 너머로.
      await expect(async () => {
        await row.locator('.wt-row-name').press(beforeSide ? 'ArrowUp' : 'ArrowDown')
        await expect.poll(async () => (await layer()).play!.behind, { timeout: 1000 }).toBe(!beforeSide)
      }).toPass()
      await expect.poll(async () => (await layer()).play!.behind).toBe(!beforeSide)
      await held.resume()
      await expect(button('후보 받기')).toBeDisabled()
      const history = await page.evaluate((target) => window.aixelStages.layerPictureHistory(target), target)
      expect(history.ok && history.runs[0]).toMatchObject({ current: false, candidates: expect.any(Array) })
      expect(history.ok && history.runs[0].candidates.length).toBeGreaterThan(0)
      const saved = await layer()
      expect(saved.body).toEqual(afterPaint)
      await page.getByLabel('그림 요청 기록').selectOption('')
      await button('판으로 확정').click()
      await expect(button('게임에 보내기')).toBeEnabled()
      await sendEffect(page, name)
      const effect = await readEffectBundle(join(lib.root, 'exports-by-game', 'w81-d4', assetId), assetId, name, null)
      const rune = effect.layers.find(({ id }) => id === saved.id)
      expect(rune).toMatchObject({
        style: 'sheet', delayMs: saved.play!.delayMs, lasts: saved.play!.lasts,
        sheet: { frameCount: afterPaint.cuts.length }
      })
      expect(Math.sign(rune!.order)).toBe(saved.play!.behind ? -1 : 1)
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('빈 값 이펙트에 첫 경로 선을 그려 저장한다', async () => {
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w87-first-path-'))
  try {
    const lib = await createLibrary(join(temp, 'library'), '첫 경로 시험')
    const app = await electron.launch({
      args: ['.', `--user-data-dir=${join(temp, 'user')}`], env: { ...process.env, AIXEL_LIBRARY: lib.root }
    })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1440, height: 900 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      await openNewAsset(page)
      await button('이펙트').click()
      await pickMethod(page, '값으로 만들기', '만드는 법')
      const shapes = page.getByRole('group', { name: '시작 모양' })
      await shapes.getByRole('button').first().click()
      await expect(button('직접 그리기')).toHaveAttribute('aria-pressed', 'false')
      await button('직접 그리기').click()
      const reuse = page.getByText(/시작 모양으로 저장.*다시 쓸 수 있습니다/)
      await expect(reuse).toBeVisible()
      if (process.env.W102_SHOTS) {
        await reuse.scrollIntoViewIfNeeded()
        await page.screenshot({ path: join(process.env.W102_SHOTS, 'value-start-shapes.png') })
      }
      await expect(button('직접 그리기')).toHaveAttribute('aria-pressed', 'true')
      await page.getByRole('textbox', { name: '이름', exact: true }).fill('첫 베기')
      await button('빈 편집기').click()
      await button('+ 경로 선').click()
      await button('새 경로 그리기').click()
      await button('이펙트 모양').click()
      await page.getByRole('button', { name: /^점 잇기/ }).click()
      const canvas = page.getByTestId('path-canvas')
      const box = (await canvas.boundingBox())!
      await canvas.click({ position: { x: box.width * 0.42, y: box.height * 0.55 } })
      await canvas.click({ position: { x: box.width * 0.58, y: box.height * 0.45 } })
      await page.getByRole('button', { name: /^저장하고 .*붙이기$/ }).click()
      const savePath = page.getByRole('dialog', { name: '경로를 저장하고 붙이기' })
      await savePath.getByLabel('경로 이름').fill('첫 경로')
      await savePath.getByRole('button', { name: '저장하고 붙이기' }).click()
      await expect(page.getByRole('region', { name: '고른 값 레이어' })).toContainText('경로 선')
      await button('라이브러리').click()
      await button('첫 베기').click()
      await expect(page.getByRole('region', { name: '고른 값 레이어' })).toContainText('경로 선')
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})

test('값 이펙트에서 표본 컷을 손질하고 색을 맞춘 뒤 끊긴 손질을 붙여 보낸다', async () => {
  test.setTimeout(90_000)
  const temp = await mkdtemp(join(tmpdir(), 'aixel-w81-value-touch-'))
  const name = '고리와 불티'
  const shots = process.env.W81_D4_SHOTS
  try {
    const lib = await createLibrary(join(temp, 'library'), '값 손질 시험')
    const profiles = libraryPaths.profiles(lib.root)
    const linked = join(profiles, 'w81-d4.json')
    const alternate = join(profiles, 'w81-d4-alt.json')
    const profile = { schemaVersion: 1, version: 1, view: 'side', tileSize: { width: 16, height: 16 },
      style: null, referenceHeight: 44, characters: [], items: [] }
    const linkedProfile = { ...profile, gameId: 'w81-d4', palette: ['#2f261d', '#ff7733', '#ffffff'] }
    const alternateProfile = { ...profile, gameId: 'w81-d4-alt', palette: ['#2f261d', '#ee6633', '#ffffff'] }
    await writeJsonAtomic(linked, linkedProfile)
    await writeJsonAtomic(alternate, alternateProfile)
    const user = join(temp, 'user')
    await mkdir(user)
    const app = await electron.launch({ args: ['.', `--user-data-dir=${user}`], env: { ...process.env, AIXEL_LIBRARY: lib.root } })
    try {
      const page = await app.firstWindow()
      await page.setViewportSize({ width: 1280, height: 760 })
      const button = (name: string) => page.getByRole('button', { name, exact: true })
      const capture = async (name: string) => { if (shots) await page.screenshot({ path: join(shots, name + '.png') }) }
      await openNewAsset(page)
      await button('이펙트').click()
      await pickMethod(page, '값으로 만들기', '만드는 법')
      await page.getByLabel('게임 프로필').selectOption('w81-d4')
      await page.getByRole('textbox', { name: '이름', exact: true }).fill(name)
      const pendingCheck = await pauseIpc(app, EFFECT_EDITOR_IPC.checks, { before: true })
      await button('빈 편집기').click()
      await expect(button('+ 빛 번짐')).toBeVisible()
      await page.setViewportSize({ width: 1440, height: 900 })
      const canvas = page.getByTestId('effect-stage-canvas')
      const canvasBox = await canvas.boundingBox()
      expect(canvasBox).not.toBeNull()
      await button('장면 설정').click()
      await expect(button('장면 설정')).toHaveAttribute('aria-expanded', 'true')
      expect(await canvas.boundingBox()).toEqual(canvasBox)
      await page.getByRole('group', { name: '바탕', exact: true }).getByRole('button', { name: '원본 크기' }).click()
      const floor = page.getByRole('group', { name: '바닥', exact: true })
      const groundPixel = () => canvas.evaluate((node: HTMLCanvasElement) =>
        [...node.getContext('2d')!.getImageData(2, node.height - 3, 1, 1).data])
      await floor.getByRole('button', { name: '밝게' }).click()
      await expect.soft.poll(groundPixel, { timeout: 1_000 }).toEqual([207, 207, 207, 255])
      await capture('value-floor-light')
      await floor.getByRole('button', { name: '어둡게' }).click()
      await expect.soft.poll(groundPixel, { timeout: 1_000 }).toEqual([32, 32, 32, 255])
      await capture('value-floor-dark')
      await page.getByRole('group', { name: '바탕', exact: true }).getByRole('button', { name: '캐릭터 위' }).click()
      await button('장면 설정').click()
      await expect(button('장면 설정')).toHaveAttribute('aria-expanded', 'false')
      expect(await canvas.boundingBox()).toEqual(canvasBox)
      await page.setViewportSize({ width: 1280, height: 760 })
      await test.step('검사 응답을 기다리는 동안 검사 목록에 막힘이 뜨지 않는다', async () => {
        const list = page.getByRole('dialog', { name: '검사 목록' })
        await pendingCheck.wait()
        try {
          await button('검사 전').click()
          await expect(list.getByText('검사 중', { exact: true })).toBeVisible()
          await expect(list.locator('.ws-check')).toHaveCount(0)
        } finally {
          await pendingCheck.resume()
        }
        await expect(list.getByText('막힘', { exact: true }).first()).toBeVisible()
        await expect(list.getByText('검사 중', { exact: true })).toBeHidden()
        await list.getByRole('button', { name: '닫기' }).click()
      })
      await capture('value-01-empty')
      await button('+ 고리').click()
      await expect(page.locator('.wt-row-name').getByText('충격파 고리')).toBeVisible()
      await button('+ 레이어').click()
      await button('+ 불티').click()
      await test.step('같은 값의 입자 수와 속도 손잡이를 각각 끌 수 있다', async () => {
        const count = { label: '입자 수', unit: '개' }, speed = { label: '속도', unit: 'px/s' }
        const read = async ({ label, unit }: typeof count) => {
          await button(`${label} 손잡이`).focus()
          return (await button(`${label} 직접 적기`).textContent())!.replace(unit, '')
        }
        const originalCount = await read(count)
        const originalSpeed = await read(speed)
        const setNumber = async (of: typeof count, value: string) => {
          await button(`${of.label} 손잡이`).focus()
          await page.keyboard.press('Enter')
          await page.getByRole('spinbutton', { name: `${of.label} ${of.unit}`, exact: true }).fill(value)
          await page.keyboard.press('Enter')
          await expect.poll(() => read(of)).toBe(value)
        }
        await setNumber(count, '10')
        await setNumber(speed, '10')
        const drag = async (label: string) => {
          const handle = button(label)
          await handle.hover({ timeout: 3000 })
          const box = (await handle.boundingBox())!
          await page.mouse.down()
          await page.mouse.move(box.x + box.width / 2 + 16, box.y + box.height / 2, { steps: 4 })
          await page.mouse.up()
        }
        await drag('입자 수 손잡이')
        await expect.poll(() => read(count)).not.toBe('10')
        expect(await read(speed)).toBe('10')
        const draggedCount = await read(count)
        await drag('속도 손잡이')
        await expect.poll(() => read(speed)).not.toBe('10')
        expect(await read(count)).toBe(draggedCount)
        await setNumber(count, originalCount)
        await setNumber(speed, originalSpeed)
      })
      await page.locator('.wt-row-name').getByText('충격파 고리').click()
      const radius = button('끝 크기 직접 적기')
      await button('끝 크기 손잡이').focus()
      await expect(radius).toHaveText('14px')
      const startRadius = button('시작 크기 직접 적기')
      const setStart = async (value: string, kept: string) => {
        await button('시작 크기 손잡이').focus()
        await page.keyboard.press('Enter')
        await page.getByRole('spinbutton', { name: '시작 크기 px' }).fill(value)
        await page.keyboard.press('Enter')
        await expect(startRadius).toHaveText(`${kept}px`)
      }
      await setStart('20', '13')
      await setStart('2', '2')
      const radiusHandle = page.getByRole('button', { name: '끝 크기 손잡이' })
      await expect(radiusHandle).toBeVisible()
      const handle = await radiusHandle.boundingBox()
      if (!handle) throw new Error('끝 크기 손잡이가 없습니다.')
      await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2)
      await page.mouse.down()
      await page.mouse.move(handle.x + 18, handle.y + handle.height / 2, { steps: 5 })
      await page.mouse.up()
      await expect(radius).not.toHaveText('14px')
      await capture('value-02-handles')
      await page.getByRole('button', { name: '손질 · 컷 2', exact: true }).click()
      const paint = page.locator('canvas[aria-label="값 표본 컷 손질"]')
      await expect(paint).toHaveAttribute('aria-disabled', 'false')
      await page.locator('input[aria-label="손질 색"]').fill('#fd7934')
      const paintBox = (await paint.boundingBox())!
      await paint.click({ position: { x: paintBox.width * 0.65, y: paintBox.height * 0.65 } })
      const checks = page.locator('.ws-checks-btn')
      await expect(checks.getByText('막힘 1')).toBeVisible()
      await button('값 손잡이').click()
      const checkList = page.getByRole('dialog', { name: '검사 목록' })
      await expect(page.locator('.d4-palette-warning')).toContainText(/팔레트 밖 색 1개, 1칸/)
      await button('색 제안 보기').click()
      await expect(page.getByRole('button', { name: '손질 · 컷 2', exact: true })).toHaveText('칠함')
      await expect(button('제안 색 받기')).toBeVisible()
      await capture('value-03-suggest-color')
      await button('제안 색 받기').click()
      await expect(page.getByText('팔레트 밖 색 1개', { exact: true })).toBeHidden()
      await expect(checks.getByText('막힘 0')).toBeVisible()
      await expect(page.getByRole('button', { name: '손질 · 컷 2', exact: true })).toHaveText('칠함')

      await button('값 손잡이').click()
      const stage = page.getByTestId('effect-stage-canvas')
      const hasOrange = () => stage.evaluate((node) => {
        const canvas = node as HTMLCanvasElement
        const pixels = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
        for (let i = 0; i < pixels.length; i += 4) {
          if (pixels[i] === 255 && pixels[i + 1] === 119 && pixels[i + 2] === 51 && pixels[i + 3] === 255) return true
        }
        return false
      })
      await expect.poll(hasOrange).toBe(true)
      await page.getByLabel('재생 속도').selectOption('0.5')
      await button('재생').click()
      await expect.poll(hasOrange, { intervals: [20] }).toBe(true)
      await button('멈춤').click()
      await button('끝 크기 손잡이').focus()
      await page.keyboard.press('Enter')
      await page.getByRole('spinbutton', { name: '끝 크기 px' }).fill('25')
      await page.keyboard.press('Enter')
      const broken = page.getByRole('combobox', { name: '끊긴 손질' })
      await expect(broken).toBeVisible()
      await button('판으로 저장').click()
      await expect(button('게임에 보내기')).toBeDisabled()
      await expectFits(page, '.ws-bar-tools')
      const compare = page.getByLabel('견줄 판')
      await compare.selectOption('1')
      const divider = page.getByRole('slider', { name: '비교 경계' })
      const opacity = page.getByRole('slider', { name: '투명도' })
      await expect(divider).toHaveValue('50')
      await expect(opacity).toBeHidden()
      await divider.press('ArrowRight')
      await expect(divider).toHaveValue('51')
      const slider = await divider.boundingBox()
      if (!slider) throw new Error('비교 경계가 없습니다.')
      const x = slider.x + slider.width * 0.51
      const y = slider.y + slider.height / 2
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + slider.width / 6, y, { steps: 3 })
      await page.mouse.up()
      expect(Number(await divider.inputValue())).toBeGreaterThan(60)
      const compareHead = await page.locator('.ws-rows-head').boundingBox()
      const compareCanvas = await stage.boundingBox()
      await captureWorkspace(page, 'value-slide')
      await button('겹쳐 보기').click()
      await expect(divider).toBeHidden()
      await expect(opacity).toBeVisible()
      await opacity.fill('31')
      await expect(opacity).toHaveValue('31')
      expect(await page.locator('.ws-rows-head').boundingBox()).toEqual(compareHead)
      expect(await stage.boundingBox()).toEqual(compareCanvas)
      await captureWorkspace(page, 'value-overlay')
      await button('비교 끄기').click()
      await expect(opacity).toBeHidden()
      await expect(divider).toBeHidden()
      expect(await stage.boundingBox()).toEqual(compareCanvas)
      await page.getByRole('button', { name: '손질 · 컷 2', exact: true }).click()
      await expect(page.getByLabel('보관한 손질')).toBeVisible()
      await expect(page.getByAltText('고른 컷의 값 그림')).toBeVisible()
      await capture('value-04-detached')
      await button('여기에 다시 붙이기').click()
      await expect(broken).toBeHidden()
      await expect(page.getByRole('button', { name: '손질 · 컷 2', exact: true })).toHaveText('칠함')
      await capture('value-05-reattached')

      await button('판으로 저장').click()
      await expect(button('게임에 보내기')).toBeEnabled()
      const dialog = page.getByRole('dialog', { name: `게임에 보내기 · ${name}` })
      const game = dialog.getByLabel('받는 게임')
      await rm(linked)
      await expect(checks.getByText('막힘 1')).toBeVisible()
      await checks.click()
      await checkList.getByRole('button', { name: /팔레트 밖 색 1개, 1칸/ }).click()
      await expect(page.getByTitle('#ee6633')).toBeVisible()
      await button('게임에 보내기').click()
      await expect(game).toHaveValue('w81-d4-alt')
      await expect(dialog.getByText('보낼 수 없음', { exact: true })).toBeVisible()
      await dialog.getByRole('button', { name: /^(닫기|취소)$/ }).click()

      await writeJsonAtomic(alternate, { ...alternateProfile, palette: linkedProfile.palette })
      await expect(checks.getByText('막힘 0')).toBeVisible()
      await expect(page.getByTitle('#ee6633')).toHaveCount(0)
      await writeJsonAtomic(alternate, { ...alternateProfile, palette: ['#2f261d', '#fa9000', '#ffffff'] })
      await expect(checks.getByText('막힘 1')).toBeVisible()
      await expect(page.getByTitle('#fa9000')).toBeVisible()

      await writeJsonAtomic(alternate, alternateProfile)
      await writeJsonAtomic(linked, linkedProfile)
      await expect(checks.getByText('막힘 0')).toBeVisible()
      await button('게임에 보내기').click()
      await expect(game).toHaveValue('w81-d4')
      await game.selectOption('w81-d4-alt')
      await expect(dialog.getByText('보낼 수 없음', { exact: true })).toBeVisible()
      await expect(dialog.getByText(/팔레트 밖 색 1개, 1칸/)).toBeVisible()
      await dialog.getByRole('button', { name: /^(닫기|취소)$/ }).click()
      await expect(checks.getByText('막힘 1')).toBeVisible()
      await expect(page.getByTitle('#ee6633')).toBeVisible()
      await button('제안 색 받기').click()
      await expect(page.getByText('팔레트 밖 색 1개', { exact: true })).toBeHidden()
      await expect(checks.getByText('막힘 0')).toBeVisible()
      await button('되돌리기').click()
      await expect(page.getByText('팔레트 밖 색 1개', { exact: true })).toBeVisible()
      await expect(button('게임에 보내기')).toBeEnabled()
      await button('게임에 보내기').click()
      await expect(game).toHaveValue('w81-d4-alt')
      await game.selectOption('w81-d4')
      await expect(dialog.getByText('컷 그림으로 구워 보내기 · 충격파 고리')).toBeVisible()
      await capture('value-06-send')
      await dialog.getByRole('button', { name: '게임에 보내기', exact: true }).click()
      await expect(dialog.getByRole('button', { name: '보냄', exact: true })).toBeVisible()
      const [assetId] = await readdir(join(lib.root, 'exports'))
      const bundle = libraryPaths.export(lib.root, assetId)
      const output = await readEffectBundle(bundle, assetId, name, { gameId: 'w81-d4', version: 1 })
      expect(output.layers.map(({ style }) => style)).toEqual(['sheet', 'sparks'])
      if (process.env.W81_D4_BUNDLE) await cp(bundle, process.env.W81_D4_BUNDLE, { recursive: true })
    } finally {
      await app.close()
    }
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
})
