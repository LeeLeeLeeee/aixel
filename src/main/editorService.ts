import { watch, type FSWatcher } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { openAsset, type AssetHandle } from '../core/asset'
import type { EditChange, Author } from '../core/edits'
import { openLibrary } from '../core/library'
import type { MethodContext } from '../core/method'
import type { CellsChange } from '../core/methods/pixel/cells'
import { addLayer, addPaletteColor, addReferenceLayer, editPaletteColor, moveLayer, renameLayer, setLayerVisible } from '../core/methods/pixel/docChanges'
import type { Layer, PixelDocument } from '../core/methods/pixel/document'
import { addFrame, addTag, changedCuts, cutIndex, deleteFrame, deleteTag, duplicateFrame, editTag, moveFrame, restoreCut, setFrameDuration, tagsOf } from '../core/methods/pixel/frameChanges'
import { drawOrder, gridFromRgba, layerGrid } from '../core/methods/pixel/grid'
import { PREVIEW_KINDS, renderFrame } from '../core/methods/pixel/render'
import { decodePng } from '../core/png'
import { josa } from '../shared/korean'
import { KIND_STAGE_LABELS } from '../shared/kinds'
import { COMMIT_BLOCKED, documentHash, StageStore } from '../core/stage'
import type { EditorAction, EditorFrame, EditorHistoryRow, EditorLayer, EditorTag, EditorView } from '../shared/editor'

const DEFAULT_STAGE = '04-touch'
const STAGE_LABELS: Record<string, string> = { '04-touch': '04 손질' }
const MOTION_STAGE = /^motion-/

function stageLabel(stageId: string): string {
  return STAGE_LABELS[stageId] ?? KIND_STAGE_LABELS[stageId] ?? (MOTION_STAGE.test(stageId) ? '동작' : stageId)
}

/** What an action adds to the edit: its reason and the cut to show after it is saved. */
interface Built {
  changes: EditChange[]
  reason?: string
  select?: string
}
const KIND_LABELS: Record<Layer['kind'], string> = { pixel: '그림', fx: '이펙트', reference: '밑그림', 'rig-part': '부위' }
const HISTORY_ROWS = 200
const STALE = '그사이 작업본이 바뀌었습니다'
const BEFORE_MISMATCH = '칸의 지금 색이 before와 달라'
const CHANGED_BEFORE_COMMIT = '확정하려던 사이 작업본이 바뀌어'

/** Edits refused because someone else changed the same cells first, or a confirm whose draft changed meanwhile. */
export class ConflictError extends Error {}

function whoLabel(author: Author): string {
  if (author === 'human') return '사람'
  if (author.startsWith('run:')) return `실행 ${author.slice(4, 12)}`
  return `도구 · ${author.slice(5)}`
}

function lockedWhy(layer: Layer): string | null {
  if (layer.kind === 'reference') return '밑그림 레이어는 밑에 깔아 보기만 하고 고치지 않습니다'
  if (layer.kind === 'rig-part') return '부위 레이어는 부위 화면에서 고칩니다'
  return null
}

/**
 * One open editor: an asset's 04 손질 draft. People's edits are applied on top of whatever the draft is now, so
 * an AI edit elsewhere on the picture does not block them; only edits to the same cells are refused (their
 * `before` no longer matches).
 */
export class EditorSession {
  private watcher: FSWatcher | null = null
  private timer: NodeJS.Timeout | null = null
  private lastHash = ''
  /** The cut the window shows; falls back to the first when it is gone (deleted, undone). */
  private selected: string | null = null

  private constructor(
    readonly root: string,
    readonly asset: AssetHandle,
    readonly stage: StageStore<PixelDocument>
  ) {}

  static async open(root: string, assetId: string, stageId = DEFAULT_STAGE): Promise<EditorSession> {
    const lib = await openLibrary(root)
    const asset = await openAsset(lib, assetId)
    if (asset.meta.method !== 'pixel') throw new Error(`픽셀 편집기는 픽셀 에셋만 엽니다(이 에셋: ${asset.meta.method})`)
    const stage = new StageStore<PixelDocument>(asset, stageId)
    if (!(await stage.hasDraft())) {
      const latest = await stage.latestVersion()
      if (!latest) throw new Error('작업본도 확정한 판도 없는 빈 에셋이라 열 그림이 없습니다')
      await stage.createDraft(latest.document, 'human')
    }
    return new EditorSession(lib.root, asset, stage)
  }

  private get ctx(): MethodContext {
    return { blobs: this.asset.blobs }
  }

  async document(): Promise<PixelDocument> {
    return (await this.stage.readDraft()).document
  }

  private shownFrame(doc: PixelDocument): string {
    return doc.frames.some((f) => f.id === this.selected) && this.selected ? this.selected : doc.frames[0].id
  }

  async view(): Promise<EditorView> {
    const draft = await this.stage.readDraft()
    const doc = draft.document
    const frameId = this.shownFrame(doc)
    const layers: EditorLayer[] = []
    for (const layer of doc.layers) {
      const grid = await layerGrid(doc, this.ctx, layer, frameId)
      layers.push({ id: layer.id, name: layer.name, kind: layer.kind, kindLabel: KIND_LABELS[layer.kind], visible: layer.visible, lockedWhy: lockedWhy(layer), cells: grid.cells })
    }
    const history: EditorHistoryRow[] = []
    for (const id of draft.history.done.slice(-HISTORY_ROWS).reverse()) {
      const bundle = await this.stage.readEdit(id)
      const cells = bundle.changes.reduce((sum, c) => sum + (c.type === 'cells' ? (c as CellsChange).cells.length : 0), 0)
      history.push({ id, who: whoLabel(bundle.author), reason: bundle.reason, amount: cells > 0 ? `${cells}칸` : '-', at: bundle.at })
    }
    const hash = documentHash(doc)
    const latest = await this.stage.latestVersion()
    const same = latest !== null && latest.documentHash === hash
    this.lastHash = hash
    const timeline = doc.frames.length > 1 || MOTION_STAGE.test(this.stage.stageId)
    const frames: EditorFrame[] = []
    for (const frame of doc.frames) {
      const cells = gridFromRgba(await renderFrame(doc, this.ctx, frame.id, PREVIEW_KINDS)).cells
      frames.push({ id: frame.id, durationMs: frame.durationMs, tags: tagsOf(doc, frame.id), cells })
    }
    const tags: EditorTag[] = doc.tags.map((t) => ({ name: t.name, from: t.from, to: t.to, fromIndex: cutIndex(doc, t.from), toIndex: cutIndex(doc, t.to), repeat: t.repeat }))
    const versionHasCut = latest?.document.frames.some((f) => f.id === frameId) ?? false
    return {
      root: this.root,
      assetId: this.asset.meta.assetId,
      assetName: this.asset.meta.name,
      stageLabel: stageLabel(this.stage.stageId),
      width: doc.width,
      height: doc.height,
      palette: doc.palette,
      frameId,
      frameNote: null,
      frames,
      tags,
      timeline,
      restoreWhy: this.restoreWhy(doc, frameId, latest?.document ?? null, latest?.version ?? 0),
      layers,
      drawOrder: drawOrder(doc, frameId),
      docHash: hash,
      history,
      canUndo: draft.history.done.length > 0,
      canRedo: draft.history.undone.length > 0,
      stateText: latest === null ? '작업본에 저장됨 · 확정 전' : same ? `v${latest.version} 확정 · 작업본과 같음` : `작업본에 저장됨 · v${latest.version} 뒤로 고친 것 있음`,
      commitWhy: same ? `작업본이 v${latest?.version} 확정 판과 같아 확정할 것이 없습니다` : null,
      compare: latest && versionHasCut
        ? { label: `확정한 판 v${latest.version}`, cells: gridFromRgba(await renderFrame(latest.document, this.ctx, frameId, PREVIEW_KINDS)).cells }
        : null
    }
  }

  private restoreWhy(doc: PixelDocument, frameId: string, version: PixelDocument | null, n: number): string | null {
    if (!version) return '확정한 판이 없어 되돌릴 곳이 없습니다'
    if (!version.frames.some((f) => f.id === frameId)) return `확정한 판 v${n}에 없는 새 컷입니다`
    // Only what each cut has of its own is compared: layer visibility or the palette can still differ.
    if (!changedCuts(version, doc).changed.includes(frameId)) return `이 컷의 칸과 시간이 확정한 판 v${n}${josa(n, '과', '와')} 같습니다`
    return null
  }

  /** Applies one action as one edit bundle by a person. Nothing is recorded when it changes nothing. */
  async act(action: EditorAction): Promise<void> {
    if (action.type === 'selectFrame') {
      cutIndex(await this.document(), action.frameId)
      this.selected = action.frameId
      return
    }
    await this.applyHuman((doc) => this.changesFor(doc, action))
  }

  async addReference(pngPath: string): Promise<void> {
    const bytes = await readFile(pngPath)
    decodePng(bytes)
    const ref = await this.asset.blobs.put(bytes, 'png')
    const name = basename(pngPath, extname(pngPath)).normalize('NFC')
    await this.applyHuman(async (doc) => ({ changes: addReferenceLayer(doc, ref, name).changes, reason: `밑그림 깔기: ${name}` }))
  }

  private async changesFor(doc: PixelDocument, action: Exclude<EditorAction, { type: 'selectFrame' }>): Promise<Built> {
    const cut = (id: string): string => `컷 ${cutIndex(doc, id) + 1}`
    const cutObj = (id: string): string => `${cut(id)}${josa(cutIndex(doc, id) + 1, '을', '를')}`
    switch (action.type) {
      case 'cells': {
        const frameId = action.frameId ?? this.shownFrame(doc)
        const change: CellsChange = { type: 'cells', layerId: action.layerId, frameId, cells: action.cells }
        const reason = action.reason ?? (doc.frames.length > 1 ? `${cut(frameId)} · 손으로 고침` : undefined)
        return { changes: action.cells.length === 0 ? [] : [change], reason }
      }
      case 'addFrame': {
        const made = addFrame(doc, { at: cutIndex(doc, action.after) + 1 })
        return { changes: made.changes, reason: `${cut(action.after)} 뒤에 빈 컷 추가`, select: made.frameId }
      }
      case 'duplicateFrame': {
        const made = duplicateFrame(doc, action.frameId)
        return { changes: made.changes, reason: `${cut(action.frameId)} 복제`, select: made.frameId }
      }
      case 'deleteFrame': {
        const at = cutIndex(doc, action.frameId)
        const next = doc.frames[at + 1] ?? doc.frames[at - 1]
        return { changes: deleteFrame(doc, action.frameId), reason: `${cut(action.frameId)} 지움`, select: next?.id }
      }
      case 'moveFrame':
        return { changes: moveFrame(doc, action.frameId, action.toIndex), reason: `${cutObj(action.frameId)} ${action.toIndex + 1}번째로 옮김`, select: action.frameId }
      case 'setDuration': {
        const was = doc.frames[cutIndex(doc, action.frameId)].durationMs
        const how = action.ms > was ? '늘림' : '줄임'
        return { changes: setFrameDuration(doc, action.frameId, action.ms), reason: `${cut(action.frameId)} 시간을 ${was}ms에서 ${action.ms}ms로 ${how}` }
      }
      case 'restoreFrame': {
        const latest = await this.stage.latestVersion()
        if (!latest) throw new Error('확정한 판이 없어 되돌릴 곳이 없습니다')
        return { changes: restoreCut(doc, latest.document, action.frameId), reason: `${cutObj(action.frameId)} 확정한 판 v${latest.version}대로 되돌림` }
      }
      case 'addTag':
        return { changes: addTag(doc, action), reason: `동작 「${action.name.trim()}」 만듦 · ${cut(action.from)}–${cutIndex(doc, action.to) + 1}` }
      case 'editTag':
        return { changes: editTag(doc, action.name, action.next), reason: `동작 「${action.next.name.trim()}」 고침 · ${cut(action.next.from)}–${cutIndex(doc, action.next.to) + 1}` }
      case 'deleteTag':
        return { changes: deleteTag(doc, action.name), reason: `동작 「${action.name}」 지움` }
      case 'addColor':
        return { changes: addPaletteColor(doc, action.color), reason: `팔레트에 색 추가 ${action.color}` }
      case 'editColor':
        return { changes: await editPaletteColor(doc, this.ctx, action.from, action.to), reason: `팔레트 색 고침 ${action.from} → ${action.to}` }
      case 'renameLayer':
        return { changes: renameLayer(doc, action.layerId, action.name), reason: `레이어 이름 바꿈: ${action.name.trim()}` }
      case 'setLayerVisible':
        return { changes: setLayerVisible(doc, action.layerId, action.visible), reason: action.visible ? '레이어 보이기' : '레이어 숨기기' }
      case 'moveLayer':
        return { changes: moveLayer(doc, action.layerId, action.delta), reason: action.delta > 0 ? '레이어를 앞으로' : '레이어를 뒤로' }
      case 'addLayer': {
        const { changes } = addLayer(doc, action.kind, action.name)
        return { changes, reason: action.kind === 'fx' ? '이펙트 레이어 추가' : '레이어 추가' }
      }
    }
  }

  /**
   * People's edits are worked out on the draft as it is now and saved against that draft's hash. If another
   * writer saves in between, they are worked out again on the new draft, once: layer and palette changes then
   * point at the right layers and colours. Cell edits carry the `before` the person saw, so cells someone else
   * changed first fail that check and are refused as a conflict.
   */
  private async applyHuman(build: (doc: PixelDocument) => Promise<Built>): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      const doc = await this.document()
      const { changes, reason, select } = await build(doc)
      if (changes.length === 0) return
      try {
        const bundle = await this.stage.applyEdit({ author: 'human', reason, baseHash: documentHash(doc), changes })
        if (bundle) this.lastHash = bundle.afterHash
        if (bundle && select) this.selected = select
        return
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (message.includes(STALE) && attempt === 0) continue
        if (message.includes(BEFORE_MISMATCH)) throw new ConflictError(`다른 쪽(AI나 다른 창)이 같은 칸을 먼저 고쳐서 이 편집은 넣지 않았습니다. ${message.slice(message.indexOf(':') + 1).trim()}`)
        throw error
      }
    }
  }

  async undo(): Promise<string | null> {
    const bundle = await this.stage.undo()
    if (bundle) this.lastHash = bundle.beforeHash
    return bundle ? `되돌림: ${whoLabel(bundle.author)} · ${bundle.reason}` : null
  }

  async redo(): Promise<string | null> {
    const bundle = await this.stage.redo()
    if (bundle) this.lastHash = bundle.afterHash
    return bundle ? `다시 함: ${whoLabel(bundle.author)} · ${bundle.reason}` : null
  }

  /** Only a person confirms; the caller asks first. `seenHash` is the draft shown when they were asked. */
  async commit(seenHash: string): Promise<number> {
    try {
      return (await this.stage.commitVersion('human', [], seenHash)).version
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (message.includes(CHANGED_BEFORE_COMMIT) || message.includes(COMMIT_BLOCKED)) throw new ConflictError(message)
      throw error
    }
  }

  /** Calls `onOutside` when draft.json changes and the change did not come from this session's last view. */
  watch(onOutside: () => void): void {
    this.watcher?.close()
    this.watcher = watch(this.stage.dir, (_event, name) => {
      if (name !== 'draft.json') return
      if (this.timer) clearTimeout(this.timer)
      this.timer = setTimeout(() => void this.checkOutside(onOutside), 150)
    })
  }

  private async checkOutside(onOutside: () => void): Promise<void> {
    try {
      if (documentHash(await this.document()) !== this.lastHash) onOutside()
    } catch {
      // draft.json is replaced by rename; a read in between can fail. The next event reads it again.
    }
  }

  close(): void {
    this.watcher?.close()
    this.watcher = null
    if (this.timer) clearTimeout(this.timer)
  }
}
