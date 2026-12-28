import { handleErrorIpc } from './errorJournal'
import { ipcMain } from 'electron'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { paintCuts, type PaintDocument } from '../shared/paint'
import { PAINT_EDITOR_IPC, PAINT_EDITOR_STAGE, type PaintComparison, type PaintEditorAction, type PaintEditorTarget, type PaintEditorTileUpload, type PaintEditorView } from '../shared/paintEditor'
import { openAsset } from '../core/asset'
import { openLibrary } from '../core/library'
import { assetViewpoint } from '../shared/mannequin'
import { readPaintRequest } from '../core/methods/paint/settings'
import { decodePaintPng, putPaintTiles, readPaintTile } from '../core/methods/paint/tiles'
import { encodePng } from '../core/png'
import { documentHash, StageStore, type DraftFile } from '../core/stage'
import { pngUrl } from '../core/stages/pictures'
import { notifyStageChanged } from './stages'

async function store(target: PaintEditorTarget): Promise<StageStore<PaintDocument>> {
  if (target.stageId !== PAINT_EDITOR_STAGE) throw new Error('다듬기의 편집기를 열어 주세요.')
  const asset = await openAsset(await openLibrary(target.root), target.assetId)
  if (asset.meta.method !== 'paint') throw new Error('2D 그림 작업본을 열어 주세요.')
  return new StageStore<PaintDocument>(asset, target.stageId)
}

async function view(stage: StageStore<PaintDocument>): Promise<PaintEditorView> {
  const draft = await stage.readDraft()
  const doc = draft.document
  const undoId = draft.history.done.at(-1) ?? null
  const last = undoId ? await stage.readEdit(undoId) : null
  const checks = [
    ...(doc.clipped?.length ? [{ text: '캔버스 밖에서 잘린 그림이 있습니다.', marks: doc.clipped }] : []),
    ...await stage.method.stageChecks?.(doc, { blobs: stage.asset.blobs, stage: { asset: stage.asset, id: stage.stageId } }) ?? []
  ]
  const { settings, profile } = await readPaintRequest(stage.asset)
  return {
    name: stage.asset.meta.name, ...(settings.kind === 'background' ? { background: true as const, sideBackground: assetViewpoint(profile) === 'side',
      pixel: !doc.originalSize && (!!settings.background.pixel || !!doc.pixel),
      design: !undoId && !!draft.origin?.startedFrom && !await stage.latestVersion() } : {}), document: doc, hash: documentHash(doc),
    cuts: paintCuts(settings),
    version: (await stage.listVersions()).at(-1) ?? null,
    undoId, redoId: draft.history.undone.at(-1) ?? null,
    lastEdit: last && { reason: last.reason, author: last.author },
    checks: checks.map(({ text, marks, ...rest }) => ({ text, marks, ...rest }))
  }
}

async function compare(stage: StageStore<PaintDocument>, hash: string): Promise<PaintComparison> {
  return stage.withCurrentDraft(hash, async (draft) => {
    const { asset, stageId, method } = stage
    const picture = async (doc: PaintDocument) => pngUrl(await method.renderPreview(doc, { blobs: asset.blobs, stage: { asset, id: stageId } }))!
    const latest = await stage.latestVersion()
    const source = draft.origin?.startedFrom
    const before: PaintComparison['before'] = []
    if (latest) before.push({ label: `확정한 ${latest.version}판`, png: await picture(latest.document) })
    else if (source) {
      const version = await new StageStore<PaintDocument>(asset, source.stageId).readVersion(source.version)
      before.push({ label: `시작 그림 ${version.version}판`, png: await picture(version.document) })
    }
    const dir = join(stage.dir, 'attempts')
    const files = await readdir(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return []
      throw error
    })
    const attempts: DraftFile<PaintDocument>[] = []
    for (const file of files.filter((name) => /^[a-f0-9]{64}\.json$/.test(name))) {
      attempts.push(JSON.parse(await readFile(join(dir, file), 'utf8')))
    }
    const previous = attempts.sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
    if (previous) before.push({ label: '이전 작업본', png: await picture(method.parseDocument(previous.document)) })
    return { before, after: await picture(draft.document) }
  })
}

async function upload(request: PaintEditorTileUpload) {
  const stage = await store(request.target)
  const { document } = await stage.readDraft()
  if (documentHash(document) !== request.baseHash) throw new Error('그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요.')
  if (!request.layerId) return putPaintTiles(request)
  const layer = document.layers.find(({ id }) => id === request.layerId)
  if (!layer || request.tiles.length > 256) throw new Error('타일을 저장할 레이어와 좌표를 확인해 주세요.')
  const originals = new Map(layer.tiles.map((tile) => [`${tile.x},${tile.y}`, tile]))
  const tiles = []
  for (const { x, y, png, changed } of request.tiles) {
    const original = originals.get(`${x},${y}`)
    if (!original || !changed) {
      tiles.push({ x, y, png })
      continue
    }
    const before = await readPaintTile(stage.asset.blobs, document.canvas, original)
    const after = decodePaintPng(png, before)
    if (!(changed instanceof Uint8Array) || changed.length !== Math.ceil(before.width * before.height / 8)) {
      throw new Error('바뀐 픽셀의 범위를 읽을 수 없습니다.')
    }
    // Canvas quantizes premultiplied RGB. Keep the original straight RGBA outside the gesture.
    for (let pixel = 0; pixel * 4 < before.data.length; pixel++) {
      if (changed[pixel >> 3] & (1 << (pixel % 8))) continue
      const offset = pixel * 4
      after.data.set(before.data.subarray(offset, offset + 4), offset)
    }
    tiles.push({ x, y, png: encodePng(after) })
  }
  return putPaintTiles({ ...request, tiles })
}

async function reply<T>(operation: () => Promise<T>) {
  try {
    return { ok: true as const, value: await operation() }
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) }
  }
}

export function registerPaintEditorIpc(): void {
  ipcMain.handle(PAINT_EDITOR_IPC.open, (_event, target: PaintEditorTarget) => reply(async () => view(await store(target))))
  ipcMain.handle(PAINT_EDITOR_IPC.readTiles, (_event, target: PaintEditorTarget, hash: string, refs: string[]) => reply(async () => {
    const stage = await store(target)
    const { document } = await stage.readDraft()
    if (documentHash(document) !== hash) throw new Error('그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요.')
    const allowed = new Set([...document.layers.flatMap(({ tiles }) => tiles), ...(document.source?.tiles ?? []), ...(document.selection ?? []), ...(document.redrawMask?.tiles ?? [])].map(({ png }) => png.hash))
    if (!Array.isArray(refs) || refs.length > 32 || refs.some((ref) => !allowed.has(ref))) throw new Error('작업본에 있는 타일을 골라 주세요.')
    return Object.fromEntries(await Promise.all(refs.map(async (ref) => [ref, await stage.asset.blobs.get({ hash: ref, ext: 'png' })])))
  }))
  handleErrorIpc(PAINT_EDITOR_IPC.putTiles, '그림 저장', 'ipc-rejected', (_event, request: PaintEditorTileUpload) => reply(() => upload(request)))
  handleErrorIpc(PAINT_EDITOR_IPC.act, '그림 저장', 'ipc-rejected', (_event, target: PaintEditorTarget, action: PaintEditorAction) => reply(async () => {
    const stage = await store(target)
    switch (action.type) {
      case 'edit': await stage.applyEdit({ author: 'human', reason: action.reason, baseHash: action.hash, changes: action.changes }); break
      case 'undo': {
        const { author } = await stage.readEdit(action.id)
        await stage.undoEdit({ id: action.id, baseHash: action.hash, author })
        break
      }
      case 'redo': await stage.redo({ id: action.id, baseHash: action.hash }); break
    }
    notifyStageChanged(target)
    return view(stage)
  }))
  ipcMain.handle(PAINT_EDITOR_IPC.compare, (_event, target: PaintEditorTarget, hash: string) => reply(async () => compare(await store(target), hash)))
}
