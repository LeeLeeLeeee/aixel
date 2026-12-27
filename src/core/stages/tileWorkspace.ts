import { checkIsOff } from '../../shared/checkSettings'
import type { StageCheck, StageTarget } from '../../shared/stages'
import { BOX_SEAMS_CHECK, MATERIAL_FINISH_STAGE, MATERIAL_VARIANT_LIMIT, WALL_FINISH_STAGE, type TileKindSettings } from '../../shared/tileKinds'
import type { TileWorkspaceCrop, TileWorkspaceCropFrame, TileWorkspaceEdit, TileWorkspaceView } from '../../shared/tileWorkspace'
import { checkTrial, readCheckSettings } from '../checkSettings'
import type { EditChange, ValueChange } from '../edits'
import { framePng } from '../kinds/run'
import { fillWallHoles, paintsEveryCell, tileEditableMask, tileMortarCells, wallProtectedRepairMask } from '../kinds/tileProtection'
import { roomMotif } from '../kinds/roomRepeats'
import { tileWorkspacePlacements } from '../kinds/tileReferences'
import { swatchLayerBlob, type TileRunOptions } from '../kinds/tileRun'
import type { CellsChange, CellEdit } from '../methods/pixel/cells'
import type { PixelDocument } from '../methods/pixel/document'
import { blankImage, decodePng, paste, pixelAt, type Rgba } from '../png'
import { documentHash } from '../stage'
import { CLEAN, PIXEL, TOUCH, stageContext } from './character'
import { readTileDrawingRequest } from './kinds'
import { pngUrl } from './pictures'
import { boxWallGuides, wallRoomPreview } from './wallRoom'
import { duplicateFrame } from '../methods/pixel/frameChanges'
import { graphLock, pinnedStage, readDraft, readPinned, readStageArtifacts, stageChecks, store, viewStage, type PixelDraft } from './state'

type Context = Awaited<ReturnType<typeof stageContext>>
type Candidate = Extract<TileWorkspaceEdit, { kind: 'paint' }>

const WALL_REPAIR_REASON = '벽 보호 칸 손질'

async function wallRepairChecks(ctx: Context, draft: PixelDraft): Promise<StageCheck[]> {
  const { checks } = await stageChecks(ctx, draft.document, draft.origin?.inputs ?? [])
  if (ctx.id !== WALL_FINISH_STAGE || !draft.history.done.length) return checks
  const stage = store(ctx)
  let hash = documentHash(draft.document)
  if (await readStageArtifacts(stage, hash)) return checks
  // Keep the last verdict's error types through consecutive repairs. The mask locates them on the current drawing.
  for (const id of [...draft.history.done].reverse()) {
    const edit = await stage.readEdit(id)
    if (edit.author !== 'human' || edit.reason !== WALL_REPAIR_REASON || edit.afterHash !== hash || !/^[a-f0-9]{64}$/.test(edit.beforeHash)) break
    hash = edit.beforeHash
    const saved = await readStageArtifacts(stage, hash)
    if (!saved) continue
    const off = await readCheckSettings(ctx.asset)
    const trial = checkTrial()
    return [...checks, ...saved.checks.filter((row) => (row.id === 'alpha' || row.id === 'palette') && !checkIsOff(ctx.id, row, off, trial))]
  }
  return checks
}

function editableOf(settings: TileKindSettings, doc: PixelDocument, cut: string, image: Rgba, repair = false) {
  return tileEditableMask(settings, image, doc.finish?.kind === 'tileset' ? doc.finish.tiles.indexOf(cut) : undefined, doc.tileMortar?.[cut], repair)
}

// Only an explicit hand edit may change mortar. Keep seams and transparent outlines locked.
function materialRepairMask(settings: TileKindSettings, image: Rgba, editable: Uint8Array) {
  const inside = tileEditableMask(settings, image, undefined, [])
  const mask = inside.map((cell, i) => editable[i] ? 0 : cell)
  return mask.some(Boolean) ? mask : undefined
}

/** Find the automatic window on old documents that predate saving a moved rectangle. */
function findCrop(image: Rgba, swatch: Rgba) {
  const best = { x: 0, y: 0, difference: image.width * image.height + 1 }
  for (let y = 0; y <= swatch.height - image.height; y++) for (let x = 0; x <= swatch.width - image.width; x++) {
    let difference = 0
    for (let dy = 0; dy < image.height && difference < best.difference; dy++) for (let dx = 0; dx < image.width; dx++) {
      const a = (dy * image.width + dx) * 4
      const b = ((y + dy) * swatch.width + x + dx) * 4
      if (image.data.subarray(a, a + 4).some((value, channel) => value !== swatch.data[b + channel])) difference++
    }
    if (difference < best.difference) Object.assign(best, { x, y, difference })
    if (!difference) return { x, y }
  }
  return { x: best.x, y: best.y }
}

export async function tileWorkspaceView(ctx: Context, doc: PixelDocument, protectedBase?: PixelDocument, options?: TileRunOptions, checks: readonly StageCheck[] = []): Promise<TileWorkspaceView> {
  const settings = (await readTileDrawingRequest(ctx.asset))?.settings
  if (!settings) throw new Error('타일 요청을 찾을 수 없습니다.')
  const pictures = await Promise.all(doc.frames.map(({ id }) => framePng(ctx.asset, doc, id)))
  const images = pictures.map(decodePng)
  const finish = doc.finish
  const ground = finish?.kind === 'tileset' ? [finish.tiles.at(-1), finish.lower ?? finish.tiles[0], ...finish.variants.upper, ...finish.variants.lower] : []
  const cuts = await Promise.all(doc.frames.map(async ({ id }, index) => {
    const image = images[index]
    const base = protectedBase?.frames.some((frame) => frame.id === id) ? protectedBase : doc
    const source = base === doc ? image : decodePng(await framePng(ctx.asset, base, id))
    const mask = editableOf(settings, base, id, source, !!protectedBase)
    const repair = settings.kind === 'wall' ? wallProtectedRepairMask(settings.wall, image, mask, checks, id, doc.palette)
      : settings.kind === 'material' && !protectedBase ? materialRepairMask(settings, image, mask) : undefined
    const motif = ground.includes(id) ? roomMotif(image) : undefined
    return { id, ...(motif && { motif }), width: image.width, height: image.height, preview: pngUrl(pictures[index]), editable: Buffer.from(mask).toString('base64'),
      ...(repair && { protectedRepair: Buffer.from(repair).toString('base64') }) }
  }))
  const swatchRef = settings.kind === 'material' && ctx.id === PIXEL ? swatchLayerBlob(doc) : null
  let crop: TileWorkspaceCrop | null = null
  if (swatchRef) {
    const bytes = await ctx.asset.blobs.get(swatchRef)
    const swatch = decodePng(bytes)
    const position = doc.materialCrop ?? findCrop(images[0], swatch)
    crop = { ...position, width: swatch.width, height: swatch.height, preview: pngUrl(bytes) }
  }
  const placements = settings.kind === 'tileset' && finish?.kind === 'tileset'
    ? tileWorkspacePlacements(settings.tileset, finish.tiles, finish.lower ?? undefined) : []
  const room = options && settings.kind === 'wall'
    ? await wallRoomPreview(ctx.asset, settings, doc, options).catch(() => null) : null
  const guides = options && ctx.id === TOUCH && settings.kind === 'wall' && paintsEveryCell(settings)
    ? await boxWallGuides(ctx.asset, settings, doc, options).catch(() => undefined) : undefined
  return { hash: documentHash(doc), settings, cuts, room, ...(guides && { guides }), palette: doc.palette, layerId: doc.layers.find(({ kind }) => kind === 'pixel')?.id ?? null, crop, placements,
    ...(finish?.kind === 'tileset' ? { tiles: finish.tiles } : {}), undo: false, redo: false }
}

export async function readTileWorkspace(target: StageTarget, options?: TileRunOptions) {
  const ctx = await stageContext(target)
  const draft = await readDraft(ctx)
  if (!draft) return null
  const checks = ctx.asset.meta.kind === 'wall' ? await wallRepairChecks(ctx, draft) : undefined
  const view = await tileWorkspaceView(ctx, draft.document, undefined, options, checks)
  let referenceCrop: TileWorkspaceCropFrame | undefined
  if (view.settings.kind === 'material' && (ctx.id === CLEAN || ctx.id === TOUCH)) {
    const pixel = await pinnedStage(ctx.asset, draft.origin?.inputs ?? [], PIXEL)
    const ref = pixel && swatchLayerBlob(pixel.document)
    if (pixel && ref) {
      const swatch = decodePng(await ctx.asset.blobs.get(ref))
      const position = pixel.document.materialCrop ?? findCrop(decodePng(await framePng(ctx.asset, pixel.document, pixel.document.frames[0].id)), swatch)
      referenceCrop = { ...position, width: swatch.width, height: swatch.height }
    }
  }
  return { ...view, referenceCrop, undo: !!draft.history.done.length, redo: !!draft.history.undone.length }
}

function bodyChange(doc: PixelDocument, cut: string, cells: CellEdit[]): CellsChange {
  const layers = doc.layers.filter(({ kind }) => kind === 'pixel')
  if (layers.length !== 1 || !doc.frames.some(({ id }) => id === cut)) throw new Error('작업할 몸 레이어와 조각을 골라 주세요.')
  return { type: 'cells', layerId: layers[0].id, frameId: cut, cells }
}

export async function tileWorkspacePaint(ctx: Context, doc: PixelDocument, edit: Candidate, allowSeam: boolean, protectedBase?: PixelDocument, checks: readonly StageCheck[] = []) {
  const settings = (await readTileDrawingRequest(ctx.asset))?.settings
  if (!settings || !doc.frames.some(({ id }) => id === edit.cut)) throw new Error('작업할 조각을 골라 주세요.')
  if (!Array.isArray(edit.cells) || !edit.cells.length || edit.cells.length > doc.width * doc.height) throw new Error('칠할 칸을 골라 주세요.')
  const image = decodePng(await framePng(ctx.asset, doc, edit.cut))
  const { width, height } = image
  const base = protectedBase ? decodePng(await framePng(ctx.asset, protectedBase, edit.cut)) : image
  const maskDoc = protectedBase ?? doc
  const savedMortar = maskDoc.tileMortar?.[edit.cut]
  const mortar = savedMortar ?? (settings.kind === 'tileset' || settings.kind === 'door' || paintsEveryCell(settings) ? undefined : tileMortarCells(settings, base))
  const editable = tileEditableMask(settings, base, maskDoc.finish?.kind === 'tileset' ? maskDoc.finish.tiles.indexOf(edit.cut) : undefined, mortar, !!protectedBase)
  const repairProtected = edit.repairProtected === true
  const repair = !repairProtected || edit.seam ? undefined
    : settings.kind === 'wall' ? wallProtectedRepairMask(settings.wall, image, editable, checks, edit.cut, doc.palette)
      : settings.kind === 'material' && allowSeam && !protectedBase ? materialRepairMask(settings, image, editable) : undefined
  const repairHint = settings.kind === 'material' ? '재질 안쪽의 줄눈을 골라 주세요.' : '검사에 나온 보호 칸을 골라 주세요.'
  if (repairProtected && !repair) throw new Error(repairHint)
  const palette = new Set(doc.palette)
  const points = new Map(edit.cells.map(({ x, y, color }) => [y * width + x, color]))
  if (edit.seam && (!allowSeam || settings.kind !== 'material' || !['horizontal', 'vertical'].includes(edit.seam))) {
    throw new Error('재질 작업본의 이음새만 쌍으로 고칠 수 있습니다.')
  }
  const seamMortar = edit.seam ? new Set(mortar) : null
  const cells: CellEdit[] = []
  const seen = new Set<number>()
  for (const { x, y, color } of edit.cells) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= width || y < 0 || y >= height || !palette.has(color)) {
      throw new Error('캔버스 안에서 팔레트 색을 골라 주세요.')
    }
    const i = y * width + x
    if (seen.has(i)) throw new Error('한 칸에 두 색을 칠할 수 없습니다.')
    seen.add(i)
    const before = pixelAt(image, x, y)
    const mate = edit.seam === 'horizontal' && y > 0 && y < height - 1 && (x === 0 || x === width - 1)
      ? y * width + width - 1 - x
      : edit.seam === 'vertical' && x > 0 && x < width - 1 && (y === 0 || y === height - 1)
        ? (height - 1 - y) * width + x : -1
    if (repair) {
      if (!repair[i]) throw new Error(repairHint)
      cells.push({ x, y, before, after: repair[i] === 2 ? null : color })
      continue
    }
    if (seamMortar && (seamMortar.has(i) || seamMortar.has(mate))) throw new Error('이음새에 닿은 줄눈은 잠겨 있습니다. 줄눈 고치기로 안쪽만 칠하세요.')
    const allowed = seamMortar ? mate >= 0 && points.get(mate) === color : editable[i]
    if (!allowed || (before === null && !(protectedBase && settings.kind === 'wall'))) throw new Error('보호 칸이나 투명 칸에는 칠할 수 없습니다.')
    if (before !== color) cells.push({ x, y, before, after: color })
  }
  return { change: bodyChange(doc, edit.cut, cells), newMortar: savedMortar === undefined ? mortar : undefined }
}

export async function tileWorkspaceFillHoles(ctx: Context, doc: PixelDocument, cut: string, base: PixelDocument): Promise<CellsChange> {
  const settings = (await readTileDrawingRequest(ctx.asset))?.settings
  if (settings?.kind !== 'wall' || !doc.frames.some(({ id }) => id === cut)) throw new Error('구멍을 메울 벽 조각 시트를 골라 주세요.')
  if (paintsEveryCell(settings)) throw new Error('상자 안 벽은 손질에서 칸을 바로 칠합니다.')
  const image = decodePng(await framePng(ctx.asset, doc, cut))
  const source = decodePng(await framePng(ctx.asset, base, cut))
  const mask = editableOf(settings, base, cut, source, true)
  return bodyChange(doc, cut, fillWallHoles(settings.wall, image, mask, doc.palette))
}

/**
 * W95 (w95-box-wall.md 5-5): 「이음 되돌리기」 in 04 of a box wall. The edge lines of the broken joins, and of every join
 * that shares an edge with them in turn, get the colours the 정리 판 has there. That picture's joins match pixel for
 * pixel, so the joins put back pass again and no join next to them is left half put back.
 */
async function restoreBoxSeams(ctx: Context, draft: PixelDraft, cut: string): Promise<CellsChange> {
  const settings = (await readTileDrawingRequest(ctx.asset))?.settings
  const doc = draft.document
  if (ctx.id !== TOUCH || !settings || !paintsEveryCell(settings) || !doc.frames.some(({ id }) => id === cut)) {
    throw new Error('상자 안 벽 세트의 손질에서 이음을 되돌립니다.')
  }
  const { checks } = await stageChecks(ctx, doc, draft.origin?.inputs ?? [])
  const seams = checks.find(({ id, ok }) => id === BOX_SEAMS_CHECK && !ok)
  // The group, not only the broken joins' lines: an edge put back matches only edges that are as the 정리 판 has them.
  const marks = seams?.restoreAreas ?? []
  if (!marks.length) throw new Error('다시 검사해 끊긴 이음을 찾은 뒤 되돌려 주세요.')
  const input = draft.origin?.inputs.find(({ stageId }) => stageId === CLEAN)
  if (!input) throw new Error('이 손질이 시작한 정리 판을 찾을 수 없습니다.')
  const clean = decodePng(await framePng(ctx.asset, (await readPinned(ctx.asset, input)).document))
  const image = decodePng(await framePng(ctx.asset, doc, cut))
  if (clean.width !== image.width || clean.height !== image.height) throw new Error('정리 판과 손질 작업본의 크기가 다릅니다.')
  const palette = new Set(doc.palette)
  const cells = new Map<number, CellEdit>()
  for (const mark of marks) for (let y = mark.y; y < mark.y + mark.height; y++) for (let x = mark.x; x < mark.x + mark.width; x++) {
    const before = pixelAt(image, x, y)
    const after = pixelAt(clean, x, y)
    if (after === null || !palette.has(after)) throw new Error('정리 판의 색이 지금 팔레트에 없어 되돌릴 수 없습니다.')
    if (before !== after) cells.set(y * image.width + x, { x, y, before, after })
  }
  return bodyChange(doc, cut, [...cells.values()])
}

async function cropMaterial(ctx: Context, doc: PixelDocument, edit: Extract<TileWorkspaceEdit, { kind: 'crop' }>): Promise<EditChange[]> {
  const settings = (await readTileDrawingRequest(ctx.asset))?.settings
  const swatch = swatchLayerBlob(doc)
  const { cut, x, y } = edit
  if (settings?.kind !== 'material' || ctx.id !== PIXEL || !swatch || doc.frames[0].id !== cut) throw new Error('픽셀 작업본의 재질 견본을 골라 주세요.')
  const sample = decodePng(await ctx.asset.blobs.get(swatch))
  const { width, height } = doc
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x + width > sample.width || y + height > sample.height) {
    throw new Error('사각형을 견본 안으로 옮겨 주세요.')
  }
  const before = decodePng(await framePng(ctx.asset, doc, cut))
  const after = blankImage(width, height)
  paste(after, sample, -x, -y)
  const changes: CellEdit[] = []
  const palette = new Set(doc.palette)
  for (let yy = 0; yy < height; yy++) for (let xx = 0; xx < width; xx++) {
    const color = pixelAt(after, xx, yy)
    if (!color || !palette.has(color)) throw new Error('사각형을 팔레트 색으로 채운 곳으로 옮겨 주세요.')
    const old = pixelAt(before, xx, yy)
    if (old !== color) changes.push({ x: xx, y: yy, before: old, after: color })
  }
  const values: ValueChange[] = [
    { type: 'value', path: ['materialCrop'], before: doc.materialCrop ?? null, after: { x, y } },
    { type: 'value', path: ['tileMortar'], before: doc.tileMortar ?? null, after: { ...doc.tileMortar, [cut]: tileMortarCells(settings, after) } }
  ]
  return changes.length ? [bodyChange(doc, cut, changes), ...values] : values
}

export async function editTileWorkspace(target: StageTarget, hash: string, edit: TileWorkspaceEdit) {
  const ctx = await stageContext(target)
  const savedHash = await graphLock(ctx.asset, async () => {
    const draft = await readDraft(ctx)
    if (!draft || documentHash(draft.document) !== hash) throw new Error('작업본이 바뀌었습니다. 다시 열어 주세요.')
    if (!(await readTileDrawingRequest(ctx.asset))) throw new Error('타일 작업본을 골라 주세요.')
    if (edit.kind === 'undo' || edit.kind === 'redo') {
      const stage = store(ctx)
      const id = (edit.kind === 'undo' ? draft.history.done : draft.history.undone).at(-1)
      if (!id) return hash
      const bundle = await stage.readEdit(id)
      if (edit.kind === 'undo') await stage.undoEdit({ id, baseHash: hash, author: bundle.author })
      else await stage.redo({ id, baseHash: hash })
      return documentHash((await stage.readDraft()).document)
    }
    if (edit.kind === 'add-variant') {
      const doc = draft.document
      if (ctx.id !== MATERIAL_FINISH_STAGE || doc.finish?.kind !== 'material') throw new Error('재질 마무리에서 변형을 더합니다.')
      if (doc.frames.length >= MATERIAL_VARIANT_LIMIT) throw new Error(`변형은 ${MATERIAL_VARIANT_LIMIT}장까지입니다.`)
      if (!doc.frames.some(({ id }) => id === edit.cut)) throw new Error('복사할 변형을 골라 주세요.')
      // The copy goes last and keeps the edges (줄눈) of the variant it came from, so the seams stay locked.
      const copy = duplicateFrame(doc, edit.cut, doc.frames.length)
      const changes: EditChange[] = [...copy.changes]
      const mortar = doc.tileMortar?.[edit.cut]
      if (mortar) changes.push({ type: 'value', path: ['tileMortar'], before: doc.tileMortar ?? null, after: { ...doc.tileMortar, [copy.frameId]: mortar } })
      await store(ctx).saveEdit({ author: 'human', baseHash: hash, reason: '재질 변형 더하기', changes })
    }
    if (edit.kind === 'restore-seams') {
      const change = await restoreBoxSeams(ctx, draft, edit.cut)
      if (change.cells.length) await store(ctx).saveEdit({ author: 'human', baseHash: hash, reason: '끊긴 이음 되돌리기', changes: [change] })
    }
    if (edit.kind === 'crop') {
      const changes = await cropMaterial(ctx, draft.document, edit)
      await store(ctx).saveEdit({ author: 'human', baseHash: hash, reason: '재질 사각형 옮김', changes })
    }
    if (edit.kind === 'paint') {
      const checks = edit.repairProtected && ctx.asset.meta.kind === 'wall'
        ? await wallRepairChecks(ctx, draft) : undefined
      const { change, newMortar } = await tileWorkspacePaint(ctx, draft.document, edit, true, undefined, checks)
      if (!change.cells.length) return hash
      const changes: EditChange[] = [change]
      if (newMortar) {
        const before = draft.document.tileMortar ?? null
        changes.push({ type: 'value', path: ['tileMortar'], before, after: { ...before, [edit.cut]: newMortar } })
      }
      const reason = edit.repairProtected ? (ctx.asset.meta.kind === 'material' ? '재질 줄눈 손질' : WALL_REPAIR_REASON)
        : edit.seam ? '재질 이음새 쌍 손질' : '타일 픽셀 칠하기'
      const saved = await store(ctx).saveEdit({ author: 'human', baseHash: hash, reason, changes })
      return saved ? documentHash(saved.document) : hash
    }
    // The next stroke must start from our write, even if another window saves immediately after it.
    return documentHash((await store(ctx).readDraft()).document)
  })
  return { ...await viewStage(ctx), savedHash }
}
