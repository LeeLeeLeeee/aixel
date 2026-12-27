import { EventEmitter } from 'node:events'
import { watch, type FSWatcher } from 'node:fs'
import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { beforeAll, expect, it, vi } from 'vitest'
import { ASSET_KINDS, createAsset } from '../../src/core/asset'
import { registerBuiltinMethods } from '../../src/core/methods'
import { prepareEffectWorkspace } from '../../src/core/effectFrames'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { importPictureSet } from '../../src/core/methods/pictureSet/import'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { confirmStage, createCharacter, openStage } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import * as stageState from '../../src/core/stages/state'
import { summarizeAssets } from '../../src/core/summary'
import { assetStatus } from '../../src/renderer/stage/words'
import { EditorSession } from '../../src/main/editorService'
import { currentLibrary } from '../../src/main/library'
import { registerPaletteIpc } from '../../src/main/palettes'
import { notifyStageChanged, registerStageIpc } from '../../src/main/stages'
import type { PictureSetFile } from '../../src/shared/assetInputs'
import { CHARACTER_TASK_IPC, type CharacterTasksResult } from '../../src/shared/characterTasks'
import { EFFECT_FRAMES_STAGE, KIND_CARDS, type KindFinish } from '../../src/shared/kinds'
import { PALETTE_IPC } from '../../src/shared/palettes'
import { STAGE_SETUP_IPC } from '../../src/shared/stageSetup'
import { STAGE_IPC, type StageResult, type StageView } from '../../src/shared/stages'
import { tempDir, tempLibrary, writeSamplePng } from './helpers'

const { handlers, getPath } = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  getPath: vi.fn()
}))
vi.mock('electron', () => ({
  app: { getPath }, dialog: {},
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler), on: handlers.set.bind(handlers) }
}))
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return { ...fs, watch: vi.fn(fs.watch) }
})

beforeAll(async () => {
  getPath.mockReturnValue(await tempDir())
  registerStageIpc()
  registerPaletteIpc()
})

it('라이브러리 목록은 모든 에셋 종류에 만들기 화면과 같은 이름을 붙인다', async () => {
  registerBuiltinMethods()
  const lib = await tempLibrary()
  await Promise.all(ASSET_KINDS.map(kind => createAsset(lib, { kind, name: kind, method: 'pixel' })))
  vi.stubEnv('AIXEL_LIBRARY', lib.root)
  try {
    const result = await currentLibrary()
    if (!result.ok) throw new Error(result.error ?? '라이브러리를 열 수 없습니다.')
    expect(result.library.assets.map(({ kind, kindLabel }) => [kind, kindLabel]).sort()).toEqual(
      ASSET_KINDS.map(kind => [kind, KIND_CARDS.find(card => card.id === kind)?.label]).sort()
    )
  } finally {
    vi.unstubAllEnvs()
  }
})

it('읽지 못한 에셋만 다시 읽고 파일이 바뀌면 참조하는 에셋도 다시 읽는다', async () => {
  const lib = await tempLibrary()
  const source = await createAsset(lib, { kind: 'prop', method: 'pixel', name: '안내판' })
  const other = await createAsset(lib, { kind: 'prop', method: 'pixel', name: '표지판' })
  await writeFile(join(other.dir, 'draft.json'), JSON.stringify({ reference: source.meta.assetId }))
  const meta = join(source.dir, 'meta.json')
  const valid = await readFile(meta)
  await writeFile(meta, '{')
  vi.stubEnv('AIXEL_LIBRARY', lib.root)
  try {
    const read = async (onChecking?: (ids: string[]) => void) => {
      const result = await currentLibrary(onChecking)
      if (!result.ok) throw new Error(result.error ?? '라이브러리를 열 수 없습니다.')
      return new Map(result.library.assets.map((row) => [row.assetId, row]))
    }
    const before = await read()
    expect(before.get(source.meta.assetId)?.problem).toBeTruthy()
    const checking = vi.fn()
    const next = await read(checking)
    expect(checking).toHaveBeenCalledWith([source.meta.assetId])
    expect(next.get(other.meta.assetId)?.revision).toBe(before.get(other.meta.assetId)?.revision)
    await writeFile(meta, valid)
    const restored = await read(checking)
    expect(restored.get(source.meta.assetId)?.problem).toBeNull()
    expect(restored.get(other.meta.assetId)?.revision).not.toBe(before.get(other.meta.assetId)?.revision)
  } finally {
    vi.unstubAllEnvs()
  }
})

function invoke(channel: string, ...args: unknown[]) {
  const handler = handlers.get(channel)
  if (!handler) throw new Error(`등록되지 않은 요청: ${channel}`)
  return handler(...args)
}

it.each(['', '망토를 두른 기사'])('그림 세트의 고른 컷이 일 화면의 시안으로 한 번만 들어간다 (요청 글 %j)', async (request) => {
  const lib = await tempLibrary()
  const folder = await tempDir()
  const first = blankImage(6, 4)
  setPixel(first, 1, 1, '#ffffff')
  await writeFile(join(folder, 'first.png'), encodePng(first))
  const picked = await writeSamplePng(folder, 'picked.png')
  const set: PictureSetFile = {
    schemaVersion: 1, view: 'side', baseDirection: 'single', anchor: null, loop: false,
    directions: [{ id: 'single', frames: [{ file: 'first.png', durationMs: 100 }, { file: 'picked.png', durationMs: 100 }] }]
  }
  await writeFile(join(folder, 'set.json'), JSON.stringify(set))
  const source = await importPictureSet(lib, folder, { kind: 'character', name: '기사 그림' })
  const sourceTarget = { root: lib.root, assetId: source.meta.assetId, stageId: '01-import' }
  const imported = await openStage(sourceTarget)
  const confirmed = await confirmStage(sourceTarget, imported.draft!.documentHash)
  const version = confirmed.versions[0]
  const { asset } = await createCharacter(lib.root, {
    name: '기사', request, gameId: null,
    assetInputs: [{
      slot: 'design', assetId: source.meta.assetId,
      version: { assetId: source.meta.assetId, stageId: sourceTarget.stageId, version: version.version, hash: version.documentHash },
      pick: { design: { direction: 'single', frame: 1 }, directions: [{ id: 'single', frames: [{ frame: 1, durationMs: 100 }] }], loop: false }
    }]
  })
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() })
  try {
    const read = (): Promise<CharacterTasksResult> =>
      invoke(CHARACTER_TASK_IPC.read, { sender }, { root: lib.root, assetId: asset.meta.assetId }) as Promise<CharacterTasksResult>
    const views = await Promise.all([read(), read()])
    for (const result of [...views, await read()]) {
      expect(result.ok).toBe(true)
      if (!result.ok) throw new Error(result.error)
      const candidates = result.view.stages.find(({ def }) => def.id === '01-design')?.design?.candidates
      expect(candidates).toHaveLength(1)
      const candidate = candidates![0]
      expect(candidate.tool).toBe('asset')
      expect(await asset.blobs.get({ hash: candidate.blob, ext: 'png' })).toEqual(await readFile(picked))
    }
  } finally {
    sender.emit('destroyed')
  }
})

it('팔레트를 만들 때 확정 그림이 없는 에셋의 이름과 이유를 돌려준다', async () => {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '녹 병정', request: '창을 든 병정', gameId: null })
  await expect(invoke(PALETTE_IPC.create, {}, lib.root, '녹색', { assetId: asset.meta.assetId })).resolves.toEqual({
    ok: false, error: '「녹 병정」에 확정한 픽셀 그림이 없어 색을 읽지 못했습니다.'
  })
})

it('부위 확정 뒤 방향 작업본이 있으면 CLI 요약과 라이브러리가 모두 방향을 가리킨다', async () => {
  const library = await tempLibrary()
  const asset = await createAsset(library, { kind: 'character', method: 'pixel', name: '녹 병정', partRig: 'biped', directionSet: 'top-down' })
  const parts = new StageStore<PixelDocument>(asset, '06-parts')
  await parts.createDraft(pixelDocument(16, 16, ['#ffffff']), 'human')
  await parts.commitVersion('human')
  const [before] = await summarizeAssets(library)
  await new StageStore<PixelDocument>(asset, '07-directions').createDraft(pixelDocument(32, 32, ['#ffffff']), 'human')
  const { stages } = await stageState.listStagesReadOnly({ root: library.root, assetId: asset.meta.assetId })
  const status = assetStatus(stages, [])
  expect(status).toMatchObject({ stageLabel: '방향', openStageId: '07-directions' })
  const [after] = await summarizeAssets(library)
  expect(after).toMatchObject({ stageLabel: status?.stageLabel, stateText: '작업본 · 확정 전' })
  expect(after.previewPng).toEqual(before.previewPng)
})

it('라이브러리를 바꾸면 같은 ID가 있어도 이전 감시와 늦게 끝난 목록을 따라가지 않는다', async () => {
  const { root } = await tempLibrary()
  const { asset } = await createCharacter(root, { name: '녹 병정', request: '창', gameId: null })
  const first = { root, assetId: asset.meta.assetId }
  const second = { ...first, root: await tempDir() }
  await cp(root, second.root, { recursive: true })
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() })
  const other = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn() })
  const watcher: FSWatcher = Object.assign(new EventEmitter(), { close: vi.fn(), ref: vi.fn(), unref: vi.fn() })
  try {
    // The windows, the profiles and the assets of one library share one watcher.
    vi.mocked(watch).mockReturnValueOnce(watcher)
    invoke(STAGE_SETUP_IPC.watchProfiles, { sender }, root)
    invoke(STAGE_SETUP_IPC.watchProfiles, { sender: other }, root)
    await expect(invoke(STAGE_IPC.list, { sender }, first)).resolves.toMatchObject({ ok: true })
    await invoke(STAGE_IPC.list, { sender: other }, first)
    const late = invoke(STAGE_IPC.list, { sender }, first)
    invoke(STAGE_SETUP_IPC.watchProfiles, { sender }, null)
    invoke(STAGE_SETUP_IPC.watchProfiles, { sender }, second.root)
    await late
    await expect(invoke(STAGE_IPC.list, { sender }, second)).resolves.toMatchObject({ ok: true })
    notifyStageChanged(first)
    await vi.waitFor(() => expect(other.send).toHaveBeenCalledWith(STAGE_IPC.changed, expect.anything()))
    expect(sender.send).not.toHaveBeenCalled()
    expect(watcher.close).not.toHaveBeenCalled()
    other.emit('destroyed')
    expect(watcher.close).toHaveBeenCalledOnce()
    notifyStageChanged(second)
    await vi.waitFor(() => expect(sender.send).toHaveBeenCalledWith(STAGE_IPC.changed, expect.anything()))
  } finally {
    sender.emit('destroyed')
    other.emit('destroyed')
  }
})

it('그림을 칠하고 읽은 단계가 늦게 도착한 감시 결과로 되돌아가지 않는다', async () => {
  const { root } = await tempLibrary()
  const { asset } = await createKindAsset({ root, name: '불씨', request: '불씨', gameId: null,
    settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 4, durationMs: 100, loop: true } }
  })
  const first = new StageStore<PixelDocument>(asset, '02-pixel')
  await first.createDraft(pixelDocument(16, 16, ['#ffffff']), 'human')
  await first.commitVersion('human')
  const target = { root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
  const prepared = await prepareEffectWorkspace(target)
  const cut = prepared.kindPanel?.effectFrames?.frames[2]
  if (!cut) throw new Error('셋째 컷이 없습니다.')
  const editor = await EditorSession.open(root, target.assetId, target.stageId)
  const { layers, docHash } = await editor.view(true)
  const snapshot = await stageState.listStagesReadOnly(target, true)
  const watcher: FSWatcher = Object.assign(new EventEmitter(), { close: vi.fn(), ref: vi.fn(), unref: vi.fn() })
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn<(channel: string, stage: StageView) => void>() })
  let release!: (value: typeof snapshot) => void
  const delayed = new Promise<typeof snapshot>((resolve) => { release = resolve })
  let markStarted!: () => void
  const started = new Promise<void>((resolve) => { markStarted = resolve })
  const list = vi.spyOn(stageState, 'listStagesReadOnly')
  try {
    vi.mocked(watch).mockReturnValueOnce(watcher)
    await expect(invoke(STAGE_IPC.list, { sender }, target)).resolves.toMatchObject({ ok: true })
    list.mockImplementationOnce(() => {
      markStarted()
      return delayed
    })
    notifyStageChanged(target)
    await started
    await editor.act({ type: 'cells', frameId: cut.id, layerId: layers[0].id, effectWorkspaceHash: docHash,
      cells: [{ x: 0, y: 0, before: null, after: '#ffffff' }]
    })
    const read = await invoke(STAGE_IPC.read, { sender }, target) as StageResult
    if (!read.ok) throw new Error(read.error)
    expect(read.stage.draft?.documentHash).not.toBe(prepared.draft?.documentHash)

    release(snapshot)
    await new Promise<void>((resolve) => setImmediate(resolve))
    const framesHash = () => sender.send.mock.calls
      .filter(([channel, stage]) => channel === STAGE_IPC.changed && stage.def.id === target.stageId)
      .map(([, stage]) => stage.draft?.documentHash)
    const seenHash = framesHash().at(-1) ?? read.stage.draft?.documentHash
    const locked = await invoke(STAGE_IPC.setEffectCutMark, { sender }, target, cut.id, 'locked', true, seenHash) as StageResult
    if (!locked.ok) throw new Error(locked.error)
    expect(locked.stage.kindPanel?.effectFrames?.frames.find(({ id }) => id === cut.id)?.locked).toBe(true)
    expect(framesHash()).not.toContain(prepared.draft?.documentHash)
    await expect.poll(() => framesHash().at(-1)).toBe(locked.stage.draft?.documentHash)
  } finally {
    release(snapshot)
    list.mockRestore()
    editor.close()
    sender.emit('destroyed')
  }
})

it('마무리 값을 저장하면 저장 전에 읽던 감시 결과를 버리고, 마무리 값이 없는 단계는 따로 알리지 않는다', async () => {
  const { root } = await tempLibrary()
  const { asset } = await createKindAsset({ root, name: '막대', request: '막대', gameId: null,
    settings: { kind: 'item', item: { size: 16, held: true, madeFor: null } }
  })
  const picture = pixelDocument(16, 16, ['#ffffff'])
  const saved: KindFinish = { kind: 'item', grip: { x: 3, y: 12 }, anchor: { x: 8, y: 16 } }
  await new StageStore<PixelDocument>(asset, '02-pixel').createDraft(picture, 'human')
  await new StageStore<PixelDocument>(asset, '05-item').createDraft({ ...picture, finish: saved }, 'human')
  const target = { root, assetId: asset.meta.assetId, stageId: '05-item' }
  const before = await openStage(target)
  const snapshot = await stageState.listStagesReadOnly(target, true)
  // This watcher never fires, so every push here is one the app asked for.
  const watcher: FSWatcher = Object.assign(new EventEmitter(), { close: vi.fn(), ref: vi.fn(), unref: vi.fn() })
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn<(channel: string, stage: StageView) => void>() })
  const pushes = () => sender.send.mock.calls.filter(([channel, stage]) => channel === STAGE_IPC.changed && stage.def.id === target.stageId)
    .map(([, stage]) => stage.draft?.documentHash)
  let release!: (value: typeof snapshot) => void
  const delayed = new Promise<typeof snapshot>((resolve) => { release = resolve })
  const list = vi.spyOn(stageState, 'listStagesReadOnly')
  try {
    vi.mocked(watch).mockReturnValueOnce(watcher)
    await expect(invoke(STAGE_IPC.list, { sender }, target)).resolves.toMatchObject({ ok: true })
    await expect(invoke(STAGE_IPC.open, { sender }, { ...target, stageId: '02-pixel' })).resolves.toMatchObject({ ok: true })
    await new Promise<void>((resolve) => setTimeout(resolve, 300))
    expect(pushes()).toEqual([])

    list.mockClear()
    list.mockImplementationOnce(() => delayed)
    notifyStageChanged(target)
    await expect.poll(() => list.mock.calls.length).toBe(1)
    const reply = await invoke(STAGE_IPC.setFinish, { sender }, target, { ...saved, anchor: { x: 8, y: 15 } }, before.draft?.documentHash) as StageResult
    if (!reply.ok) throw new Error(reply.error)
    release(snapshot)
    await expect.poll(() => pushes().length).toBeGreaterThan(0)
    await new Promise<void>((resolve) => setTimeout(resolve, 200))
    expect(pushes()).toEqual([reply.stage.draft?.documentHash])
  } finally {
    release(snapshot)
    list.mockRestore()
    sender.emit('destroyed')
  }
})

it('확정하면 확정 전에 읽던 감시 결과를 버리고, 에셋이 바뀔 때마다 목록 알림은 한 번만 보낸다', async () => {
  const { root } = await tempLibrary()
  const { asset } = await createKindAsset({ root, name: '막대', request: '막대', gameId: null,
    settings: { kind: 'item', item: { size: 16, held: true, madeFor: null } }
  })
  const target = { root, assetId: asset.meta.assetId, stageId: '03-clean' }
  await new StageStore<PixelDocument>(asset, target.stageId).createDraft(pixelDocument(16, 16, ['#ffffff']), 'human')
  const before = await openStage(target)
  const snapshot = await stageState.listStagesReadOnly(target, true)
  const watcher: FSWatcher = Object.assign(new EventEmitter(), { close: vi.fn(), ref: vi.fn(), unref: vi.fn() })
  const sender = Object.assign(new EventEmitter(), { isDestroyed: () => false, send: vi.fn<(channel: string, stage: StageView) => void>() })
  const pushes = () => sender.send.mock.calls.filter(([channel, stage]) => channel === STAGE_IPC.changed && stage.def.id === target.stageId)
    .map(([, stage]) => stage.state)
  let release!: (value: typeof snapshot) => void
  const delayed = new Promise<typeof snapshot>((resolve) => { release = resolve })
  const list = vi.spyOn(stageState, 'listStagesReadOnly')
  try {
    vi.mocked(watch).mockReturnValueOnce(watcher)
    await expect(invoke(STAGE_IPC.list, { sender }, target)).resolves.toMatchObject({ ok: true })
    list.mockClear()
    list.mockImplementationOnce(() => delayed)
    notifyStageChanged(target)
    await expect.poll(() => list.mock.calls.length).toBe(1)
    const reply = await invoke(STAGE_IPC.confirm, { sender }, target, before.draft?.documentHash) as StageResult
    if (!reply.ok) throw new Error(reply.error)
    expect(reply.stage.state).toBe('confirmed')
    release(snapshot)
    await expect.poll(() => pushes().length).toBeGreaterThan(0)
    await new Promise<void>((resolve) => setTimeout(resolve, 200))
    expect(pushes()).toEqual(['confirmed'])
    expect(sender.send.mock.calls.filter(([channel]) => channel === STAGE_IPC.listChanged)).toHaveLength(1)
  } finally {
    release(snapshot)
    list.mockRestore()
    sender.emit('destroyed')
  }
})
