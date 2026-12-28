import { designJobs, trackDesignJob } from './designJobs'
import { captureError, handleErrorIpc } from './errorJournal'
import { clipboard, dialog, ipcMain, nativeImage } from 'electron'
import { readFile } from 'node:fs/promises'
import { basename } from 'node:path'
import {
  STYLE_IMAGE_LIMIT, STYLE_IPC, STYLE_RUN_IPC, type AixelStyleRunApi, type StyleAssetImage,
  type StyleDraft, type StyleEdit, type StyleImageRef, type StyleRef, type StyleReply, type StyleTarget
} from '../shared/styles'
import type { InputVersionRef } from '../shared/stages'
import { openAsset, type AssetHandle } from '../core/asset'
import { listAssetIds, openLibrary, readProfile, type Library } from '../core/library'
import { getMethod } from '../core/method'
import { StageStore, type VersionFile } from '../core/stage'
import { stageGraph } from '../core/stages/kinds'
import { PROP_FINISH_STAGE, PROP_STATES_STAGE } from '../shared/kinds'
import { pngUrl } from '../core/stages/pictures'
import {
  createStyleDraft, discardStyleDraft, duplicateStyle, listStyleDrafts, listStyleTests, listStyles,
  publishStyleDraft, putStyleImages, readStyle, readStyleImage,
  removeStyle, removeStyleTest, saveStyle, saveStyleDraft, styleUsage
} from '../core/styles'

async function reply<T>(root: string, work: (lib: Library) => Promise<T>): Promise<StyleReply<T>> {
  try {
    return { ok: true, value: await work(await openLibrary(root)) }
  } catch (error) {
    captureError(error)
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function checkId(id: string, allowLeadingDot = false): void {
  if (typeof id !== 'string' || !id || (!allowLeadingDot && id.startsWith('.')) || /[/\\\0]/.test(id)) {
    throw new Error('저장 경로를 읽을 수 없습니다.')
  }
}

function localAsset(lib: Library, id: string): Promise<AssetHandle> {
  checkId(id)
  return openAsset(lib, id)
}

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function asPng(bytes: Uint8Array): Buffer {
  if (!(bytes instanceof Uint8Array)) throw new Error('그림이 아님')
  const buffer = Buffer.from(bytes)
  const image = nativeImage.createFromBuffer(buffer)
  if (image.isEmpty()) throw new Error('그림이 아님')
  return buffer.subarray(0, pngSignature.length).equals(pngSignature) ? buffer : image.toPNG()
}

async function pickImages(lib: Library, target: StyleTarget, limit: number): Promise<StyleImageRef[]> {
  if (!Number.isInteger(limit) || limit < 1 || limit > STYLE_IMAGE_LIMIT) throw new Error('그림을 더 넣을 수 없습니다.')
  const picked = await dialog.showOpenDialog({
    title: '그림 고르기',
    properties: limit === 1 ? ['openFile'] : ['openFile', 'multiSelections'],
    filters: [{ name: '그림', extensions: ['png', 'jpg', 'jpeg'] }]
  })
  if (picked.canceled) return []
  if (picked.filePaths.length > limit) throw new Error(`그림을 ${limit}장까지 더 넣을 수 있습니다.`)
  const images = await Promise.all(picked.filePaths.map(async (path) => ({ bytes: asPng(await readFile(path)), name: basename(path) })))
  return putStyleImages(lib, target, images)
}

async function clipboardPng(): Promise<Buffer> {
  for (const item of await clipboard.read()) {
    const type = item.types.includes('image/png') ? 'image/png'
      : item.types.find((mime): mime is `image/${string}` => mime.startsWith('image/'))
    if (type) return asPng(new Uint8Array(await (await item.getType(type)).arrayBuffer()))
  }
  throw new Error('그림이 아님')
}

async function pasteImage(lib: Library, target: StyleTarget, bytes?: Uint8Array): Promise<StyleImageRef> {
  const png = bytes === undefined ? await clipboardPng() : asPng(bytes)
  const [image] = await putStyleImages(lib, target, [{ bytes: png, name: '붙여넣은 그림' }])
  return image
}

async function confirmedPictureStages(asset: AssetHandle): Promise<string[]> {
  const graph = await stageGraph(asset)
  const output = graph.exportStage === PROP_STATES_STAGE ? PROP_FINISH_STAGE : graph.exportStage ?? getMethod(asset.meta.method).exportStage
  return [...new Set([output, ...graph.stages.slice().reverse().map(({ id }) => id)])]
}

function preview(asset: AssetHandle, stageId: string, version: VersionFile<unknown>): Promise<Buffer | null> {
  return getMethod(asset.meta.method).renderPreview(version.document, { blobs: asset.blobs, stage: { asset, id: stageId } })
}

async function assetImages(lib: Library): Promise<StyleAssetImage[]> {
  const choices = await Promise.allSettled((await listAssetIds(lib)).map(async (assetId) => {
    const asset = await openAsset(lib, assetId)
    for (const stageId of await confirmedPictureStages(asset)) {
      const version = await new StageStore(asset, stageId).latestVersion().catch(() => null)
      if (version && await preview(asset, stageId, version).catch(() => null)) {
        return { name: asset.meta.name, version: { assetId, stageId, version: version.version, hash: version.documentHash } }
      }
    }
    return null
  }))
  return choices.flatMap((choice) => choice.status === 'fulfilled' && choice.value ? [choice.value] : [])
    .sort((a, b) => a.name.localeCompare(b.name, 'ko'))
}

async function copyAssetImage(lib: Library, target: StyleTarget, source: InputVersionRef): Promise<StyleImageRef> {
  const asset = await localAsset(lib, source.assetId)
  if (!Number.isSafeInteger(source.version) || source.version < 1 ||
      !(await confirmedPictureStages(asset)).includes(source.stageId)) {
    throw new Error('확정한 에셋 그림을 골라 주세요.')
  }
  const stage = new StageStore(asset, source.stageId)
  const version = await stage.readVersion(source.version)
  if (version.documentHash !== source.hash) throw new Error('고른 에셋 판을 찾을 수 없습니다.')
  const bytes = await preview(asset, source.stageId, version)
  if (!bytes) throw new Error('확정한 에셋 그림을 찾을 수 없습니다.')
  const [image] = await putStyleImages(lib, target, [{ bytes, name: asset.meta.name }])
  return image
}

async function gameStyle(lib: Library, gameId: string): Promise<StyleRef | null> {
  checkId(gameId, true)
  try {
    const profile = await readProfile(lib, gameId)
    if (profile.gameId !== gameId) throw new Error('게임 프로필을 읽을 수 없습니다.')
    return profile.styleRef ?? null
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
    throw error
  }
}

const runHandlers: Partial<AixelStyleRunApi> = {}

export function registerStyleRunHandlers(handlers: Partial<AixelStyleRunApi>): void {
  Object.assign(runHandlers, handlers)
}

function registerRun<K extends keyof AixelStyleRunApi>(
  key: K, invoke: (api: Partial<AixelStyleRunApi>, input: Parameters<AixelStyleRunApi[K]>[0], event: Electron.IpcMainInvokeEvent) => Promise<Awaited<ReturnType<AixelStyleRunApi[K]>> | undefined> | undefined
): void {
  handleErrorIpc(STYLE_RUN_IPC[key], '화풍 실행', 'ipc-rejected', async (event, input: Parameters<AixelStyleRunApi[K]>[0]) => {
    try {
      return await invoke(runHandlers, input, event) ?? { ok: false, error: '아직 화풍 요청을 보낼 수 없습니다.' }
    } catch (error) {
      captureError(error)
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  })
}

export function registerStyleIpc(): void {
  ipcMain.handle(STYLE_IPC.list, (_event, root: string) => reply(root, listStyles))
  ipcMain.handle(STYLE_IPC.read, (_event, root: string, styleId: string, version?: number) =>
    reply(root, (lib) => readStyle(lib, styleId, version)))
  ipcMain.handle(STYLE_IPC.usage, (_event, root: string, styleId: string) => reply(root, (lib) => styleUsage(lib, styleId)))
  handleErrorIpc(STYLE_IPC.save, '스타일 저장', 'ipc-rejected', (_event, root: string, styleId: string, expectedVersion: number, edit: StyleEdit) =>
    reply(root, (lib) => saveStyle(lib, styleId, expectedVersion, edit)))
  handleErrorIpc(STYLE_IPC.duplicate, '스타일 저장', 'ipc-rejected', (_event, root: string, source: StyleRef, name: string) =>
    reply(root, (lib) => duplicateStyle(lib, source, name)))
  handleErrorIpc(STYLE_IPC.remove, '스타일 저장', 'ipc-rejected', (_event, root: string, styleId: string) => reply(root, (lib) => removeStyle(lib, styleId)))
  handleErrorIpc(STYLE_IPC.createDraft, '스타일 저장', 'ipc-rejected', (_event, root: string) => reply(root, createStyleDraft))
  ipcMain.handle(STYLE_IPC.listDrafts, (_event, root: string) => reply(root, listStyleDrafts))
  handleErrorIpc(STYLE_IPC.saveDraft, '스타일 저장', 'ipc-rejected', (_event, root: string, draft: StyleDraft) => reply(root, (lib) => saveStyleDraft(lib, draft)))
  handleErrorIpc(STYLE_IPC.publishDraft, '스타일 저장', 'ipc-rejected', (_event, root: string, draftId: string, edit: StyleEdit, expectedRevision: number) =>
    reply(root, (lib) => publishStyleDraft(lib, draftId, edit, expectedRevision)))
  handleErrorIpc(STYLE_IPC.discardDraft, '스타일 저장', 'ipc-rejected', (_event, root: string, draftId: string) =>
    reply(root, (lib) => discardStyleDraft(lib, draftId)))
  ipcMain.handle(STYLE_IPC.tests, (_event, root: string, target: StyleTarget) => reply(root, (lib) => listStyleTests(lib, target)))
  handleErrorIpc(STYLE_IPC.removeTest, '스타일 저장', 'ipc-rejected', (_event, root: string, target: StyleTarget, testId: string) =>
    reply(root, (lib) => removeStyleTest(lib, target, testId)))
  ipcMain.handle(STYLE_IPC.readImage, (_event, root: string, target: StyleTarget, image: StyleImageRef) =>
    reply(root, async (lib) => pngUrl(await readStyleImage(lib, target, image))))
  handleErrorIpc(STYLE_IPC.pickImages, '스타일 저장', 'ipc-rejected', (_event, root: string, target: StyleTarget, limit: number) =>
    reply(root, (lib) => pickImages(lib, target, limit)))
  handleErrorIpc(STYLE_IPC.pasteImage, '스타일 저장', 'ipc-rejected', (_event, root: string, target: StyleTarget, bytes?: Uint8Array) =>
    reply(root, (lib) => pasteImage(lib, target, bytes)))
  ipcMain.handle(STYLE_IPC.assetImages, (_event, root: string) => reply(root, assetImages))
  handleErrorIpc(STYLE_IPC.copyAssetImage, '스타일 저장', 'ipc-rejected', (_event, root: string, target: StyleTarget, source: InputVersionRef) =>
    reply(root, (lib) => copyAssetImage(lib, target, source)))
  ipcMain.handle(STYLE_IPC.gameStyle, (_event, root: string, gameId: string) => reply(root, (lib) => gameStyle(lib, gameId)))

  ipcMain.handle(STYLE_IPC.designJobs, designJobs)
  registerRun('infer', (api, input, { sender }) =>
    trackDesignJob(sender, input.root, '화풍 초안 채우는 중', () => api.infer?.(input)))
  registerRun('cancelInfer', (api, input) => api.cancelInfer?.(input))
  registerRun('test', (api, input, { sender }) =>
    trackDesignJob(sender, input.root, '화풍 시험 그림 그리는 중', () => api.test?.(input)))
  registerRun('suggestFeatures', (api, input, { sender }) =>
    trackDesignJob(sender, input.root, '남길 특징 찾는 중', () => api.suggestFeatures?.(input)))
  registerRun('redraw', (api, input, { sender }) =>
    trackDesignJob(sender, input, '이미지 개선 중', () => api.redraw?.(input)))
  registerRun('cancelRedraw', (api, input) => api.cancelRedraw?.(input))
  registerRun('pixelize', (api, input, { sender }) =>
    trackDesignJob(sender, input, '픽셀화 준비 중', (update) => api.pixelize?.(input, (display) => {
      update(display.progress === '준비 중' ? '픽셀화 준비 중' : display.progress, display.lastResponseAt)
      if (!sender.isDestroyed()) sender.send(STYLE_IPC.pixelizeProgress, input.runId, display)
    })))
  registerRun('cancelPixelize', (api, input) => api.cancelPixelize?.(input))
}
