import { openAsset, type AssetHandle } from './asset'
import { LookOnlyBlobs } from './blobs'
import type { EditChange, ValueChange } from './edits'
import { palettePictureSources, renderPaletteCut, selectExportPreview, type PalettePictureSource } from './exportBundle'
import { checkedGameId } from './gameExport'
import { hashJson } from './hash'
import { openLibrary, readProfile } from './library'
import { addPaletteColor } from './methods/pixel/docChanges'
import type { PixelDocument } from './methods/pixel/document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { decodePng, encodePng, pixelAt, setPixel, type Rgba } from './png'
import { documentHash, StageStore } from './stage'
import { exportStageOf } from './stages/kinds'
import { editorConfirmMotion, openMotion } from './stages/motions'
import { pngUrl } from './stages/pictures'
import { confirmStage, graphLock, openStageReadOnly } from './stages/state'
import type { PaletteFixAction, PaletteFixTarget, PaletteFixView } from '../shared/exportPreview'
import { isMotionStage } from '../shared/motions'

const CHANGED = '그사이 그림이나 게임 팔레트가 바뀌었습니다. 색 줄을 다시 열어 주세요.'
const SHARED = '부위나 마무리에서 나온 색입니다. 부위 그림이나 마무리 설정에서 고쳐 주세요.'
const OTHER_CELLS = '이 색을 바꾸면 선택한 칸 밖의 그림도 달라집니다. 직접 손질에서 고쳐 주세요.'

function paintColor(image: Rgba, x: number, y: number, color: string): void {
  const i = (y * image.width + x) * 4 + 3
  const alpha = image.data[i]
  setPixel(image, x, y, color)
  image.data[i] = alpha
}

function matches(image: Rgba, color: string): number[] {
  const cells: number[] = []
  for (let i = 0; i < image.width * image.height; i++) {
    if (pixelAt(image, i % image.width, Math.floor(i / image.width))?.slice(0, 7) === color) cells.push(i)
  }
  return cells
}

async function replaceCutColor(asset: AssetHandle, source: PalettePictureSource, frameId: string,
  cells: number[], from: string, to: string): Promise<ValueChange[]> {
  const { doc } = source
  const owners = new Map<number, { index: number; color: string }>()
  await renderFrame(doc, { blobs: asset.blobs }, frameId, source.motion ? PREVIEW_KINDS : BODY_KINDS,
    source.imported?.smooth, undefined, (index, image, x, y) => {
      for (const cell of cells) {
        const cx = cell % doc.width - x
        const cy = Math.floor(cell / doc.width) - y
        if (cx < 0 || cy < 0 || cx >= image.width || cy >= image.height) continue
        const color = pixelAt(image, cx, cy)
        if (color) owners.set(cell, { index, color })
      }
    })
  const images = new Map<number, Rgba>()
  for (const cell of cells) {
    const owner = owners.get(cell)
    if (!owner || owner.color.slice(0, 7) !== from) throw new Error(SHARED)
    const layer = doc.layers[owner.index]
    if (layer.kind !== 'pixel' && layer.kind !== 'fx') throw new Error(SHARED)
    const cel = layer.cels[frameId]
    if (!cel) throw new Error(SHARED)
    let image = images.get(owner.index)
    if (!image) images.set(owner.index, image = decodePng(await asset.blobs.get(cel.image)))
    paintColor(image, cell % doc.width - cel.x, Math.floor(cell / doc.width) - cel.y, to)
  }
  const changes: ValueChange[] = []
  for (const [index, image] of images) {
    const layer = doc.layers[index]
    if (layer.kind !== 'pixel' && layer.kind !== 'fx') continue
    const { image: before } = layer.cels[frameId]
    const after = await asset.blobs.put(encodePng(image), 'png')
    changes.push({ type: 'value', path: ['layers', index, 'cels', frameId, 'image'], before: { ...before }, after: { ...after } })
    layer.cels[frameId].image = after
  }
  return changes
}

function samePicture(a: Rgba, b: Rgba): boolean {
  if (a.width !== b.width || a.height !== b.height) return false
  for (let i = 0; i < a.data.length; i += 4) {
    if (!a.data[i + 3] && !b.data[i + 3]) continue
    if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] ||
        a.data[i + 2] !== b.data[i + 2] || a.data[i + 3] !== b.data[i + 3]) return false
  }
  return true
}

export async function characterPaletteFix(target: PaletteFixTarget, action: PaletteFixAction) {
  const lib = await openLibrary(target.root)
  const first = await openAsset(lib, target.assetId)
  const result = await graphLock(first, async () => {
    const asset = await openAsset(lib, target.assetId)
    const profile = await readProfile(lib, checkedGameId(target.gameId))
    const palette = [...new Set(profile.palette?.map(color => color.toLowerCase().slice(0, 7)))]
    if (profile.gameId !== target.gameId || !palette.length || palette.includes(target.color) ||
        !/^#[0-9a-f]{6}$/.test(target.color)) throw new Error(CHANGED)
    const base = await new StageStore(asset, await exportStageOf(asset)).latestVersion()
    if (!base) throw new Error(CHANGED)
    const selection = await selectExportPreview(asset, base, target.gameId)
    if (selection.blockers.length) throw new Error(selection.blockers[0])
    const sources = palettePictureSources(selection)
    const source = sources.get(target.path)
    if (!source) throw new Error('가져올 때 보존한 그림입니다. 원본 그림에서 색을 고쳐 주세요.')
    const stage = new StageStore<PixelDocument>(asset, source.stageId)
    const confirmed = await stage.latestVersion()
    if (!confirmed || confirmed.version !== source.version) throw new Error(CHANGED)
    const revision = hashJson([base.documentHash, selection.expectedVersions, confirmed.documentHash, profile.version, palette])
    if (action.kind !== 'open' && action.revision !== revision) throw new Error(CHANGED)
    const draft = await stage.hasDraft() ? await stage.readDraft() : null
    if (draft?.origin?.pending) throw new Error('그림을 준비하고 있습니다. 준비가 끝나면 다시 열어 주세요.')
    const doc = draft?.document ?? source.doc
    const draftHash = documentHash(doc)
    let editId: string | undefined
    let displayed = doc
    if (action.kind === 'confirm') {
      if (draft?.history.done.at(-1) !== action.editId || action.draftHash !== draftHash) throw new Error(CHANGED)
      return { confirm: { root: lib.root, assetId: target.assetId, stageId: source.stageId }, draftHash }
    }
    if (action.kind === 'undo' || action.kind === 'redo') {
      const expect = { id: action.editId, baseHash: action.draftHash }
      if (action.kind === 'undo') {
        const undone = await stage.undoEdit({ ...expect, author: 'human' })
        if (!undone) throw new Error(CHANGED)
        displayed = undone.document
      } else {
        if (!await stage.redo(expect)) throw new Error(CHANGED)
        displayed = (await stage.readDraft()).document
      }
      editId = action.editId
    }
    const cuts: PaletteFixView['cuts'] = []
    const images: Rgba[] = []
    for (const [i, id] of source.frameIds.entries()) {
      const image = await renderPaletteCut(asset, { ...source, doc: displayed }, id)
      images.push(image)
      cuts.push({ number: i + 1, picture: pngUrl(encodePng(image))!, cells: matches(image, target.color) })
    }
    const view: PaletteFixView = { revision, draftHash: documentHash(displayed), width: doc.width, height: doc.height, palette, cuts }
    if (action.kind !== 'apply' && action.kind !== 'preview') return { view, editId }
    if (action.draftHash !== draftHash || !palette.includes(action.replacement) || !action.cuts.length ||
        new Set(action.cuts).size !== action.cuts.length ||
        action.cuts.some(number => !Number.isInteger(number) || !cuts[number - 1]?.cells.length)) throw new Error(CHANGED)

    const previewAsset = { ...asset, blobs: new LookOnlyBlobs(asset.blobs.dir) }
    const changedDoc = structuredClone(doc)
    const changedSource = { ...source, doc: changedDoc }
    const changes: EditChange[] = []
    if (!doc.palette.includes(action.replacement)) {
      changes.push(...addPaletteColor(doc, action.replacement))
      changedDoc.palette.push(action.replacement)
    }
    const pixelChanges: ValueChange[] = []
    const selected = new Map<string, number[]>()
    for (const number of action.cuts) {
      const id = source.frameIds[number - 1]
      const cells = cuts[number - 1].cells
      if (draftHash !== documentHash(source.doc)) {
        const original = await renderPaletteCut(asset, source, id)
        if (matches(original, target.color).join() !== cells.join()) {
          throw new Error('확정판과 작업본에서 이 색의 자리가 다릅니다. 손질에서 작업본을 확인해 주세요.')
        }
      }
      selected.set(id, cells)
      pixelChanges.push(...await replaceCutColor(previewAsset, changedSource, id, cells, target.color, action.replacement))
    }

    for (const [path, related] of sources) {
      if (related.stageId !== source.stageId || related.version !== source.version) continue
      for (const [i, id] of related.frameIds.entries()) {
        const expected = path === target.path ? images[i] : await renderPaletteCut(asset, { ...related, doc }, id)
        const actual = await renderPaletteCut(previewAsset, { ...related, doc: changedDoc }, id)
        for (const cell of path === target.path ? selected.get(id) ?? [] : []) {
          const x = cell % expected.width
          const y = Math.floor(cell / expected.width)
          paintColor(expected, x, y, action.replacement)
        }
        if (!samePicture(expected, actual)) throw new Error(OTHER_CELLS)
        if (path === target.path && selected.has(id)) cuts[i].after = pngUrl(encodePng(actual))!
      }
    }
    if (action.kind === 'preview') return { view }
    for (const change of pixelChanges) {
      const ref = change.after as { hash: string; ext: string }
      await asset.blobs.put(await previewAsset.blobs.get(ref), ref.ext)
    }
    if (!draft) await stage.createDraft(confirmed.document, 'human', {
      inputs: confirmed.inputs, startedFrom: { assetId: target.assetId, stageId: source.stageId, version: confirmed.version, hash: confirmed.documentHash }
    })
    const saved = await stage.saveEdit({ author: 'human', baseHash: draftHash, changes: [...changes, ...pixelChanges],
      reason: `게임 팔레트에 맞춰 ${target.color} → ${action.replacement}` })
    if (!saved) throw new Error(CHANGED)
    return { view: { ...view, draftHash: saved.bundle.afterHash }, editId: saved.bundle.id }
  })
  if (!('confirm' in result) || !result.confirm) return result
  if (action.kind !== 'confirm') throw new Error(CHANGED)
  if (isMotionStage(result.confirm.stageId)) {
    const motion = await openMotion(result.confirm)
    if (motion.draftHash === result.draftHash && !motion.canConfirm && !motion.canConfirmWithIssues &&
        !motion.review && !motion.polish && !motion.needsSourceChoice && !motion.drawnBlocks?.length) {
      return { reviewNeeded: { stageId: result.confirm.stageId, producer: motion.producer } }
    }
    return editorConfirmMotion(result.confirm, result.draftHash, action.reason)
  }
  const stage = await openStageReadOnly(result.confirm)
  const review = stage.confirmReason
  if (review && !action.reason?.trim()) return { reasonFor: review.text }
  const done = await confirmStage(result.confirm, result.draftHash,
    review && action.reason ? { reason: action.reason, checks: review.checks } : undefined)
  return { version: done.versions.at(-1)!.version }
}
