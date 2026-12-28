import { isPortrait } from '../shared/initialPose'
import { parsePaintDocument } from './methods/paint/document'
import { exportPaintFiles } from './methods/paint/export'
import { saveFills } from './weaponless'
import type { WeaponFills } from '../shared/exportPreview'
import { sha256 } from './hash'
import { readFile, stat } from 'node:fs/promises'
import { doorCellId, doorSentMark } from './kinds/doorExport'
import { join } from 'node:path'
import { sameFinish } from '../shared/finish'
import { EFFECT_VALUES_METHOD } from '../shared/effects/editor'
import type { AssetGameInfo } from '../shared/api'
import { copiedPerGame, ITEM_FINISH_STAGE, KIND_BUNDLE_FILES, PROP_FINISH_STAGE } from '../shared/kinds'
import { confirmedItemAnimation } from './kinds/itemAnimation'
import { confirmPendingProp, pendingPropAnimation, PROP_ANIMATION_CHANGED, propAnimationOf } from './kinds/propAnimation'
import { roomCompatibilityWarning } from '../shared/profileCompatibility'
import { parseQuarterSides } from '../shared/quarterSides'
import { NO_PROFILE_DEFAULTS } from '../shared/stages'
import { TILE_KIND_BUNDLE_FILES } from '../shared/tileKinds'
import { openAsset, rigConfigurationNumber, type AssetHandle } from './asset'
import {
  alreadySent, checkGameTarget, bundleDirections, bundleHistory, pendingExport, publishedFile, publishedVersion, readPublishedBundle, renderExportPreviewCut, samePublishedBundle,
  selectExportPreview, writeExportBundle, type ExportOptions, type PublishedBundle,
  gameFolders
} from './exportBundle'
import { exportTargetId, gameExportDir } from './gameExport'
import { sentFinish } from './exportFinish'
import { exportRigFields } from './exportRig'
import { asInt, asRecord } from '../shared/json'
import { exists, readJson } from './fsx'
import { bakeLayeredProp } from './layeredBake'
import { PAINT_METHOD } from './methods/paint'
import { readPaintSettings } from './methods/paint/settings'
import { BASE_PICTURE } from './methods/pixel'
import type { PixelDocument } from './methods/pixel/document'
import { exportedQuarterSides } from './kinds/tileExport'
import { blankImage, decodePng, encodePng, paste, type Rgba } from './png'
import { changedCells, pngUrl } from './stages/pictures'
import type { LayeredSendPreview } from '../shared/layered/types'
import { libraryPaths, assetProfileState, paletteWarning, profileText, readProfile, type Library } from './library'
import { assetPaletteState } from './palette'
import { characterViewpoint } from '../shared/mannequin'
import { directionDefaults, readSavedCharacterSpec } from './stages/character'
import { exportStageOf, readKindRequest, readTileRequest } from './stages/kinds'
import { sentMotions } from './stages/motions'
import { drawnVersion } from './stages/drawnCuts'
import { getMethod } from './method'
import { bundleTrail, trailSend } from './trail'
import { TRAIL_KIND_WORDS, TRAIL_STAGE, trailFile } from '../shared/trail'
import { DIRECTION_SETS, DIRECTION_WORDS, RIG_STAGES, type Direction } from '../shared/rig'
import { EXPORT_PLAN_CHANGED, type ExportHistoryEntry, type ExportPreview, type ExportPreviewComparison, type ExportPreviewRow } from '../shared/exportPreview'
import { sendPartsStamp } from './sendParts'
import { StageStore, type VersionFile } from './stage'
import { withStageLock } from './stageLock'

const NO_BASE = '확정한 판이 없어 게임에 보낼 수 없습니다. 먼저 확정해 주세요.'

/**
 * The export bundle version a confirmed version went out as (`stages/<id>/exported/v<N>.json`), or null.
 * A bundle published just before the app stopped counts too; the next send writes its missing mark.
 */
export async function exportedAs(stage: StageStore, version: number, selected?: string | null): Promise<number | null> {
  const target = await exportTargetId(stage.asset, selected)
  if (target && stage.asset.meta.kind === 'door') {
    const path = doorSentMark(stage, version, target)
    if (!await exists(path)) return null
    const mark = asRecord(await readJson(path), 'exported')
    const published = await readPublishedBundle(stage.asset, target)
    const edition = published?.exportJson.exportVersion
    return edition && edition === mark.exportVersion ? edition : null
  }
  if (target) {
    const published = await readPublishedBundle(stage.asset, target)
    if (!published) return null
    const history = await bundleHistory(stage.asset, published, target)
    return history.find(row => row.exportVersion === published.exportJson.exportVersion && (row.rigConfiguration ?? 1) === rigConfigurationNumber(stage.asset.meta) &&
      row.stages.some(mark => mark.stageId === stage.stageId && mark.version === version))?.exportVersion ?? null
  }
  const pending = await pendingExport(stage.asset, stage.dir)
  if (pending?.version === version) return pending.exportVersion
  return markedExport(stage, version)
}

async function markedExport(stage: StageStore, version: number): Promise<number | null> {
  const path = join(stage.dir, 'exported', `v${version}.json`)
  if (await exists(path)) return asInt(asRecord(await readJson(path), 'exported').exportVersion, 'exportVersion', 1)
  return null
}

/** The confirmed effect version that produced the bundle currently in exports/. */
export async function publishedEffectVersion(stage: StageStore, gameId?: string | null): Promise<number | null> {
  const published = (await readPublishedBundle(stage.asset, gameId))?.exportJson.exportVersion
  if (!published) return null
  const pending = await pendingExport(stage.asset, stage.dir)
  if (!await exportTargetId(stage.asset, gameId) && pending?.exportVersion === published) return pending.version
  for (const version of (await stage.listVersions()).reverse()) {
    if (await exportedAs(stage, version, gameId) === published) return version
  }
  return null
}

async function samePublishedQuarterSides(asset: AssetHandle, selected?: string | null): Promise<boolean> {
  const settings = (await readTileRequest(asset))?.settings
  if (settings?.kind !== 'tileset' || settings.tileset.view !== 'quarter') return true
  const published = await readPublishedBundle(asset, selected)
  if (!published) return false
  try {
    const bytes = await publishedFile(published, TILE_KIND_BUNDLE_FILES.tileset.json)
    const { quarterSides } = asRecord(JSON.parse(bytes.toString()), 'tileset.json')
    const previous = parseQuarterSides(quarterSides)
    if (quarterSides !== undefined && !previous) return false
    return JSON.stringify(previous) === JSON.stringify(await exportedQuarterSides(asset, settings.tileset, await exportTargetId(asset, selected)))
  } catch {
    return false
  }
}

/** A change to the bundle contents can make a confirmed version sendable again. */
export async function bundleExportedAs(stage: StageStore, version: number, newest: boolean, selected?: string | null): Promise<number | null> {
  const { lib, meta } = stage.asset
  const sent = await exportedAs(stage, version, selected)
  if (sent === null) return null
  if (meta.kind === 'background' && meta.method === 'paint') {
    const doc = parsePaintDocument((await stage.readVersion(version)).document)
    if (doc.schemaVersion === 1) return sent
    const published = await readPublishedBundle(stage.asset, selected)
    if (!published || published.exportJson.exportVersion !== sent) return null
    const output = await exportPaintFiles(doc, { blobs: stage.asset.blobs, stage: { asset: stage.asset, id: stage.stageId } })
    try {
      if (JSON.stringify(JSON.parse((await publishedFile(published, 'asset.json')).toString())) !== JSON.stringify(output.assetJson)) return null
      for (const file of output.files) {
        if (sha256(await readFile(join(published.dir, file.path))) !== sha256(file.bytes)) return null
      }
      return sent
    } catch { return null }
  }
  if (meta.kind === 'effect') {
    const published = await readPublishedBundle(stage.asset, selected)
    if (!published || published.exportJson.exportVersion !== sent) return null
    const { dir } = published
    if (meta.method === EFFECT_VALUES_METHOD && await exists(join(dir, 'sheet.png'))) return null
  }
  // M41: turning motion off or on moves the send between 05 and 06; a version whose bundle another stage replaced goes again.
  if (meta.kind === 'tileset' && await publishedVersion(gameExportDir(lib.root, meta.assetId, await exportTargetId(stage.asset, selected))) !== sent) return null
  if (!newest || meta.method !== 'pixel' || stage.stageId !== await exportStageOf(stage.asset)) return sent
  if (meta.kind === 'tileset' && !await samePublishedQuarterSides(stage.asset, selected)) return null
  if (meta.kind === 'character' && meta.rigConfigurations) {
    const manifest = (await readPublishedBundle(stage.asset))?.exportJson
    if (manifest?.exportVersion !== sent || (manifest.rigConfiguration ?? 1) !== rigConfigurationNumber(meta)) return null
  }
  if (meta.kind === 'wall') {
    const published = await readPublishedBundle(stage.asset, selected)
    if (Object.hasOwn(published?.exportJson.files ?? {}, 'shade.png')) return null
  }
  const finish = await sentFinish(stage.asset, selected)
  if (finish !== undefined && !sameFinish(finish, stage.asset.meta.finish)) return null
  const pending = await exportTargetId(stage.asset, selected) ? null : await pendingExport(stage.asset, stage.dir)
  if (meta.kind === 'item') {
    const published = await readPublishedBundle(stage.asset, selected)
    if (!published || published.exportJson.exportVersion !== sent) return null
    const sourceStage = new StageStore<PixelDocument>(stage.asset, ITEM_FINISH_STAGE)
    const source = await sourceStage.latestVersion()
    const animation = source ? await confirmedItemAnimation(stage.asset, source) : null
    if (!animation) return Object.hasOwn(published.exportJson.files, KIND_BUNDLE_FILES.item.animation) ? null : sent
    const marked = pending?.motions?.[animation.stageId]?.version === animation.version
      ? pending.exportVersion : await exportedAs(new StageStore(stage.asset, animation.stageId), animation.version, selected)
    return marked === sent ? sent : null
  }
  if (meta.kind === 'prop') {
    if (newest && await pendingPropAnimation(stage.asset)) return null
    const source = await new StageStore<PixelDocument>(stage.asset, PROP_FINISH_STAGE).latestVersion()
    const animation = source && await propAnimationOf(stage.asset, source)
    if (!animation) {
      const published = await readPublishedBundle(stage.asset, selected)
      return Object.hasOwn(published?.exportJson.files ?? {}, KIND_BUNDLE_FILES.prop.animation) ? null : sent
    }
    const { stageId, version: cuts } = animation.version
    const marked = pending?.motions?.[stageId]?.version === cuts
      ? pending.exportVersion : await exportedAs(new StageStore(stage.asset, stageId), cuts, selected)
    return marked === sent ? sent : null
  }
  for (const { stage: motion, latest } of await sentMotions(stage.asset)) {
    if (!latest) continue
    const marked = pending?.motions?.[motion.stageId]?.version === latest.version
      ? pending.exportVersion : await exportedAs(motion, latest.version)
    if (marked !== sent) return null
  }
  const directions = await bundleDirections(stage.asset, await stage.readVersion(version))
  if (directions && pending?.motions?.[directions.stageId]?.version !== directions.version &&
      await exportedAs(new StageStore(stage.asset, directions.stageId), directions.version) !== sent) return null
  const trail = meta.kind === 'character' ? await bundleTrail(stage.asset) : null
  // The last bundle had the snake, or the legs, and this one goes without.
  if (!trail && meta.kind === 'character' && Object.hasOwn((await readPublishedBundle(stage.asset, selected))?.exportJson.files ?? {}, trailFile('head'))) return null
  if (trail && pending?.motions?.[TRAIL_STAGE]?.version !== trail.version &&
      await exportedAs(new StageStore(stage.asset, TRAIL_STAGE), trail.version, selected) !== sent) return null
  return sent
}

function assertNewest(latest: { version: number } | null, version: number): void {
  if (latest && latest.version !== version) {
    throw new Error(`${EXPORT_PLAN_CHANGED}${latest.version}판이 확정됐습니다. 화면을 보고 다시 보내 주세요.`)
  }
}

/**
 * 게임에 보내기: the whole asset at its newest confirmed version of the export stage becomes the next bundle version.
 * `version` is the confirmed version the person saw; a newer one confirmed meanwhile, or one already sent, is refused.
 * Runs under the stage graph lock so a confirm cannot land halfway.
 */
export async function sendToGame(lib: Library, assetId: string, version: number, options?: Pick<ExportOptions, 'resourceRoot' | 'pythonPath' | 'exportGameId' | 'expectedVersions' | 'allowOmittedPriorMotions'> & { expectedParts?: string; confirmProp?: (name: string, cuts: number, hasConfirmed: boolean) => Promise<'draft' | 'confirmed' | 'cancel'> }): Promise<{ version: number; exportVersion: number; background?: boolean; olderSourceMotions?: string[] }> {
  const first = await openAsset(lib, assetId)
  const pending = options?.confirmProp && await pendingPropAnimation(first)
  let useConfirmed = false
  if (pending && options?.confirmProp) {
    // Ask only when a yes can be sent.
    assertNewest(await new StageStore(first, await exportStageOf(first)).latestVersion(), version)
    if (pending.moved) throw new Error(PROP_ANIMATION_CHANGED)
    const choice = await options.confirmProp(first.meta.name, pending.count, pending.confirmed !== null)
    if (choice === 'cancel') throw new Error('성공 연출을 확정하지 않았습니다. 작업본은 그대로 남아 있습니다.')
    useConfirmed = choice === 'confirmed'
  }
  return withStageLock(join(first.dir, '.stage-graph-lock'), async () => {
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore(asset, await exportStageOf(asset))
    const latest = await stage.latestVersion()
    if (!latest) throw new Error(options?.expectedVersions ? `${EXPORT_PLAN_CHANGED}확정한 기준 판이 없어졌습니다.` : NO_BASE)
    assertNewest(latest, version)
    if (options?.expectedParts !== undefined && await sendPartsStamp(asset, version) !== options.expectedParts) {
      throw new Error(`${EXPORT_PLAN_CHANGED}함께 보낼 판이 바뀌었습니다. 화면을 보고 다시 보내 주세요.`)
    }
    if (pending && useConfirmed && (!pending.confirmed || (await pending.stage.latestVersion())?.version !== pending.confirmed)) {
      throw new Error(PROP_ANIMATION_CHANGED)
    }
    if (pending && !useConfirmed) await confirmPendingProp(asset, pending.hash)
    if ((options?.expectedVersions === undefined && !await exportTargetId(asset, options?.exportGameId)) || asset.meta.method !== 'pixel' || asset.meta.kind !== 'character') {
      const sent = await bundleExportedAs(stage, version, true, options?.exportGameId)
      if (sent !== null) throw new Error(alreadySent(version, sent))
    }
    const { exportJson, olderSourceMotions } = await writeExportBundle(lib, assetId, options, version)
    return { version, exportVersion: exportJson.exportVersion, ...(asset.meta.kind === 'background' && { background: true }), ...(olderSourceMotions.length ? { olderSourceMotions } : {}) }
  })
}

const HISTORY_NOTE = '남아 있는 보냄 표식만 모았습니다. 같은 판을 다시 보내면 지난 표식을 덮어써 일부 항목이나 묶음이 빠질 수 있습니다.'

type RigFields = Awaited<ReturnType<typeof exportRigFields>>
type PublishedLayout = {
  motions?: Record<string, RigFields & { frameWidth?: number; frameHeight?: number }>
  directions?: { base: Direction; drawn: Direction[]; flip: Partial<Record<Direction, Direction>> }
}

interface PreviewCut {
  doc: PixelDocument
  frameId: string
  frameIds?: string[]
  flip?: boolean
  hiddenRig?: boolean
}

function flipPicture(image: Rgba): Rgba {
  const result = blankImage(image.width, image.height)
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < image.width; x++) {
      const from = (y * image.width + x) * 4
      result.data.set(image.data.subarray(from, from + 4), (y * image.width + image.width - 1 - x) * 4)
    }
  }
  return result
}

function priorDirection(layout: PublishedLayout | null, direction: Direction) {
  const set = layout?.directions
  if (!set) return null
  const source = set.drawn.includes(direction) ? direction : set.flip[direction]
  if (!source || !set.drawn.includes(source)) return null
  return { file: source === set.base ? `${BASE_PICTURE}.png` : `${BASE_PICTURE}-${source}.png`, flip: source !== direction }
}

function points(fields: RigFields | undefined): Map<string, [number, number]> {
  const entries = new Map<string, [number, number]>()
  for (const part of fields?.partRig?.frames[0]?.parts ?? []) {
    if (part.pivot) entries.set(JSON.stringify([part.id]), part.pivot)
    for (const [id, point] of Object.entries(part.tips ?? {})) entries.set(JSON.stringify([part.id, id]), point)
  }
  return entries
}

async function compareCut(row: ExportPreviewRow, current: Rgba | null, currentRig: RigFields | undefined,
  published: PublishedBundle | null, layout: PublishedLayout | null, last: ExportHistoryEntry['stages']): Promise<ExportPreviewComparison> {
  const direction = row.kind === 'direction' && row.direction ? priorDirection(layout, row.direction) : null
  const stageId = row.kind === 'base' || row.id.startsWith('tag:') ? last.find(({ stageId }) =>
    stageId === RIG_STAGES[1] || stageId === '04-touch')?.stageId : row.stageId
  const previousVersion = last.find((mark) => mark.stageId === stageId)?.version ?? null
  const empty = { current: pngUrl(current ? encodePng(current) : null), previous: null, previousVersion: null, changedCells: null, movedPoints: null }
  if (!current) return { ...empty, status: 'picture-missing', reason: '이번에 보낼 그림을 읽을 수 없습니다.' }
  if (!published) return { ...empty, status: 'new', reason: '아직 보낸 적이 없습니다.' }
  const priorMotions = published.exportJson.motions ?? {}
  const hadRow = row.kind === 'base' || (row.kind === 'motion' && Object.hasOwn(priorMotions, row.name)) || direction !== null
  if (!hadRow && (row.kind !== 'direction' || layout)) {
    return { ...empty, status: 'new', reason: '지난 묶음에 없던 항목입니다.' }
  }
  if (previousVersion === null) return { ...empty, status: 'record-missing', reason: '지난 묶음의 판 기록이 남아 있지 않습니다.' }

  const file = direction?.file ?? `${row.name}.png`
  const fields = layout?.motions?.[row.name]
  const previous = await (async () => {
    if (row.kind === 'direction' && !direction) return null
    const image = decodePng(await publishedFile(published, file))
    if (row.kind !== 'motion') return direction?.flip ? flipPicture(image) : image
    const width = fields?.frameWidth
    const height = fields?.frameHeight
    if (!width || !height || width > image.width || height > image.height) return null
    const first = blankImage(width, height)
    paste(first, image, 0, 0, undefined, true)
    return first
  })().catch(() => null)
  if (!previous) return { ...empty, previousVersion, status: 'picture-missing', reason: '지난 묶음의 비교 그림을 읽을 수 없습니다.' }

  const before = row.kind === 'direction' ? new Map<string, [number, number]>() : points(fields)
  const after = before.size ? points(currentRig) : null
  const pairs = after ? [...before].flatMap(([id, point]) => {
    const other = after.get(id)
    return other ? [[point, other]] : []
  }) : []
  return {
    ...empty, status: 'ready', previous: pngUrl(encodePng(previous)), previousVersion,
    changedCells: changedCells(previous, current).length,
    movedPoints: pairs.length ? pairs.filter(([[x, y], [newX, newY]]) => x !== newX || y !== newY).length : null,
    ...(!pairs.length && { movedPointsReason: '두 판에서 함께 비교할 수 있는 관절점이 없습니다.' })
  }
}

async function previewRows(asset: AssetHandle, version: VersionFile<unknown>, selection: Awaited<ReturnType<typeof selectExportPreview>>,
  published: PublishedBundle | null, last: ExportHistoryEntry['stages'], blockers: string[]): Promise<ExportPreviewRow[]> {
  const { baseId, doc, rigDoc, directions, tagged, motions, baseChange, held } = selection
  const rows: { row: ExportPreviewRow; cut?: PreviewCut }[] = []
  const set = directions?.document.directions
  const base = { doc: rigDoc ?? doc, frameId: baseId }
  rows.push({ row: {
    id: 'base', stageId: version.stageId, version: version.version, name: BASE_PICTURE, label: '기준 그림',
    kind: 'base', frameCount: 1, direction: set?.base, ...baseChange
  }, cut: base })
  if (directions && set) {
    for (const direction of DIRECTION_SETS[set.set].allowed) {
      if (direction === set.base) continue
      const drawn = set.drawn[direction]
      const source = set.flip[direction]
      const frameId = drawn ?? (source === set.base ? baseId : source ? set.drawn[source] : undefined)
      if (!frameId) continue
      rows.push({ row: {
        id: `direction:${direction}`, stageId: directions.stageId, version: directions.version, name: `${BASE_PICTURE}-${direction}`,
        label: DIRECTION_WORDS[direction], kind: 'direction', frameCount: 1, direction, reflectedFrom: drawn ? undefined : source, source: directions.inputs[0]
      }, cut: { doc: !drawn && source === set.base ? base.doc : directions.document, frameId, flip: !drawn } })
    }
  }
  for (const { name, frames } of tagged) {
    if (name === BASE_PICTURE) continue
    rows.push({ row: {
      id: `tag:${name}`, stageId: version.stageId, version: version.version, name, label: name, kind: 'motion', frameCount: frames.length
    }, cut: { doc, frameId: frames[0].id, frameIds: frames.map(({ id }) => id) } })
  }
  for (const { stage, settings, latest, exclusion, olderSource, source, latestSource } of motions) {
    const { name } = settings.request
    const { dir, of } = settings
    rows.push({ row: {
      id: stage.stageId, stageId: stage.stageId, kind: 'motion', name,
      label: dir && of ? `${of} · ${DIRECTION_WORDS[dir]}` : name, direction: dir, originalMotion: of, version: latest?.version ?? null,
      frameCount: latest?.document.frames.length ?? 0, exclusion, olderSource, source: source ?? latest?.inputs[0], latestSource
    }, cut: latest && !exclusion ? {
      doc: latest.document, frameId: latest.document.frames[0].id, frameIds: latest.document.frames.map(({ id }) => id),
      hiddenRig: drawnVersion(settings, latest.document)
    } : undefined })
  }
  const layout = published ? await publishedFile(published, 'asset.json').then((bytes) => JSON.parse(bytes.toString()) as PublishedLayout).catch(() => null) : null
  const results = await Promise.all(rows.map(async ({ row, cut }) => {
    if (!cut) return row
    const [image, fields] = await Promise.all([
      renderExportPreviewCut(asset, cut.doc, cut.frameId, row.kind === 'motion')
        .then((picture) => cut.flip ? flipPicture(picture) : picture, () => null),
      row.kind === 'direction' ? undefined :
        exportRigFields(cut.doc, cut.frameIds ?? [cut.frameId], asset.blobs, held, cut.hiddenRig).catch(() => undefined)
    ])
    const emptyBase = row.kind === 'base' && image && !image.data.some((v, i) => i % 4 === 3 && v !== 0)
    return { ...row, ...(fields?.hand?.sideUnknown?.includes(true) && { sideUnknown: true }),
      comparison: await compareCut(row, emptyBase ? null : image, fields, published, layout, last) }
  }))
  for (const { label, comparison } of results) {
    if (comparison?.current === null) blockers.push(`「${label}」의 보낼 그림을 읽을 수 없습니다.`)
  }
  return results
}

async function isSideView(asset: AssetHandle): Promise<boolean> {
  if (asset.meta.directionSet || asset.meta.assetFields?.directions) return false
  if (asset.meta.viewpoint) return asset.meta.viewpoint === 'side'
  const spec = await readSavedCharacterSpec(asset)
  const view = spec?.defaults?.camera ?? spec?.profile?.camera ?? spec?.defaults?.view ?? spec?.profile?.view
  return (view ?? (asset.meta.profile ? null : NO_PROFILE_DEFAULTS.view)) === 'side'
}

/** Read the exact plan, last published pictures and stage marks together, without producing a bundle or assigning ids. */
export async function readExportPreview(lib: Library, assetId: string, selected?: string | null): Promise<ExportPreview> {
  const first = await openAsset(lib, assetId)
  return withStageLock(join(first.dir, '.stage-graph-lock'), () => withStageLock(join(first.dir, '.export-lock'), async () => {
    const asset = await openAsset(lib, assetId)
    if (isPortrait(asset.meta.composition) && !Object.keys(asset.meta.motions).length) throw new Error('상반신과 얼굴 그림은 PNG로 내보낼 수 있습니다')
    const baseStageId = await exportStageOf(asset)
    const target = await exportTargetId(asset, selected)
    const [version, published] = await Promise.all([
      new StageStore(asset, baseStageId).latestVersion(), readPublishedBundle(asset, target)
    ])
    const history = await bundleHistory(asset, published, target ?? undefined)
    const lastExport = published ? { exportVersion: published.exportJson.exportVersion, at: published.at } : null
    const { camera, base } = characterViewpoint(await directionDefaults(asset), asset.meta)
    const gameDirections = camera === 'side' ? [base] : DIRECTION_SETS[camera === 'quarter' ? 'quarter' : 'top-down'].allowed
    const overview = {
      baseStageId, baseVersion: version?.version ?? null, sideView: false, baseDirection: base, gameDirections, lastExport, history, historyNote: target ? '이 게임에 보낸 묶음입니다.' : HISTORY_NOTE,
      rows: [], expectedVersions: { baseStageId, stages: {}, sources: {}, settingsHash: '' }, olderSourceMotions: []
    }
    if (!version) return { ...overview, blockers: [NO_BASE] }
    let selection
    try {
      selection = await selectExportPreview(asset, version, target)
    } catch (error) {
      return { ...overview, blockers: [error instanceof Error ? error.message : String(error)] }
    }
    const { blockers, expectedVersions, omittedPriorMotions } = selection
    const notes = target && !blockers.length ? await checkGameTarget(asset, selection, target) : {}
    const sent = await samePublishedBundle(asset, version, selection, published, history)
    if (sent !== null) blockers.push(alreadySent(version.version, sent))
    const last = history.find((entry) => entry.exportVersion === lastExport?.exportVersion)?.stages ?? []
    const [rows, sideView] = await Promise.all([
      previewRows(asset, version, selection, published, last, blockers),
      selection.directions?.document.directions ? false : isSideView(asset).catch(() => false)
    ])
    const olderSourceMotions = rows.filter(({ kind, olderSource }) => kind === 'motion' && olderSource).map(({ name }) => name)
    const set = selection.directions?.document.directions
    const trail = await trailSend(asset)
    if (trail && selection.trailNotes.length) trail.notes = selection.trailNotes
    return { ...overview, rows, sideView, ...(trail && { trail }), blockers, ...notes, expectedVersions, olderSourceMotions, omittedPriorMotions,
      ...(selection.weaponless.length && { weaponless: selection.weaponless.map(({ name, cuts }) => ({ name, cuts })) }),
      ...(selection.standNote && { standNote: selection.standNote }),
      ...(set && { baseDirection: set.base, gameDirections: DIRECTION_SETS[set.set].allowed }) }
  }))
}

export async function saveWeaponFills(lib: Library, assetId: string, gameId: string | null | undefined, settingsHash: string, changes: WeaponFills) {
  const asset = await openAsset(lib, assetId)
  return withStageLock(join(asset.dir, '.stage-graph-lock'), () => withStageLock(join(asset.dir, '.export-lock'), async () => {
    const version = await new StageStore(asset, await exportStageOf(asset)).latestVersion()
    if (!version) throw new Error(NO_BASE)
    const plan = await selectExportPreview(asset, version, gameId)
    if (settingsHash !== plan.expectedVersions.settingsHash) throw new Error('보낼 그림이 바뀌었습니다. 다시 읽어 주세요.')
    await saveFills(asset, plan.weaponless.flatMap(m => m.cuts), changes)
  }))
}

/** Before confirmation, use the same baked data and palette as the export. */
export async function inspectLayeredProp(lib: Library, assetId: string, version: number, gameId: string | null): Promise<LayeredSendPreview> {
  const asset = await openAsset(lib, assetId)
  const request = await readKindRequest(asset)
  if (!request?.layered || request.settings.kind !== 'prop' || request.settings.prop.exitFrame) {
    throw new Error('레이어 소품의 제작 설정을 읽을 수 없습니다.')
  }
  const stage = new StageStore<PixelDocument>(asset, await exportStageOf(asset))
  const latest = await stage.latestVersion()
  if (latest?.version !== version) throw new Error('마무리의 최신 확정 판을 열어 주세요.')
  const baked = await bakeLayeredProp(asset, latest.document, gameId, true)
  const roomWarning = await assetRoomWarning(asset, gameId ?? undefined)
  return {
    picture: pngUrl(baked.picture), canvas: baked.manifest.canvas, rows: baked.rows,
    adjusted: baked.adjusted, emptyLayers: baked.emptyLayers, issues: baked.issues,
    ...(roomWarning && { roomWarning })
  }
}

/** Compare saved production settings to the game's current rules. */
export async function assetRoomWarning(asset: AssetHandle, gameId = asset.meta.profile?.gameId): Promise<string | null> {
  const { kind, method } = asset.meta
  if (!gameId || (kind !== 'prop' && kind !== 'material' && kind !== 'tileset' && kind !== 'wall' && kind !== 'door')) return null
  try {
    const profile = await readProfile(asset.lib, gameId)
    const settings = kind !== 'prop' ? (await readTileRequest(asset))?.settings
      : method === PAINT_METHOD ? await readPaintSettings(asset) : (await readKindRequest(asset))?.settings
    return settings ? roomCompatibilityWarning(profile, settings) : null
  } catch {
    // The preview is advisory. Missing or unreadable profiles already have their own notice.
    return null
  }
}

/** The bundle last published in `exports/<assetId>/`, or null when the asset was never sent. */
export async function lastExport(lib: Library, assetId: string): Promise<{ exportVersion: number; at: string } | null> {
  // W96: a door set has no bundle of its own; every one of its sends publishes the 「위 닫힘」 cell.
  const own = join(libraryPaths.export(lib.root, assetId), 'export.json')
  const path = await exists(own) ? own : join(libraryPaths.export(lib.root, doorCellId(assetId, 'up', 'closed')), 'export.json')
  if (!(await exists(path))) return null
  return {
    exportVersion: asInt(asRecord(await readJson(path), 'export.json').exportVersion, 'exportVersion', 1),
    at: (await stat(path)).mtime.toISOString()
  }
}

/**
 * W65: what a character's last bundle carried (the 기준 그림 and each motion by 판, a direction's motion too, from the
 * `exported/v<N>.json` marks the send left) and the motions with a confirmed 판 it lacks. 리뷰 3: the 기준 그림 is looked
 * for on the stage the bundle really went out from: 부위 now, or 손질 when it was sent before 모형 and 부위 were added.
 * Read for characters only (`assetGameState`).
 */
export async function lastSentParts(asset: AssetHandle, exportVersion: number): Promise<{ parts: { label: string; version: number }[]; newer: string[] }> {
  const sentIn = async (stage: StageStore): Promise<number | null> => {
    for (const n of (await stage.listVersions()).reverse()) if (await exportedAs(stage, n) === exportVersion) return n
    return null
  }
  const parts: { label: string; version: number }[] = []
  const newer: string[] = []
  const baseStageId = await exportStageOf(asset)
  const baseStage = new StageStore(asset, baseStageId)
  const latestBase = await baseStage.latestVersion()
  for (const stageId of new Set([baseStageId, getMethod(asset.meta.method).exportStage])) {
    const base = await sentIn(new StageStore(asset, stageId))
    if (base !== null) {
      parts.push({ label: '기준 그림', version: base })
      break
    }
  }
  if (latestBase && await exportedAs(baseStage, latestBase.version) !== exportVersion) newer.push('기준 그림')
  const directions = latestBase && await bundleDirections(asset, latestBase).catch(() => null)
  if (directions && await exportedAs(new StageStore(asset, directions.stageId), directions.version) !== exportVersion) newer.push('방향 그림')
  // 리뷰 4: a direction's motion is listed by its own 판 too, named as people read it (「걷기 · 왼쪽 위」).
  const motions = (await sentMotions(asset)).sort((a, b) => Number(!!a.settings.dir) - Number(!!b.settings.dir))
  for (const { stage, settings, latest } of motions) {
    const label = settings.dir && settings.of ? `${settings.of} · ${DIRECTION_WORDS[settings.dir]}` : settings.request.name
    const version = await sentIn(stage)
    if (version !== null) parts.push({ label, version })
    if (latest && (version === null || latest.version > version)) newer.push(label)
  }
  const trail = await bundleTrail(asset)
  if (trail) {
    const version = await sentIn(new StageStore(asset, TRAIL_STAGE))
    const label = TRAIL_KIND_WORDS[trail.document.kind]
    if (version !== null) parts.push({ label, version })
    if (version !== trail.version) newer.push(label)
  }
  return { parts, newer }
}

/** The other games that already have the newest confirmed version. */
async function otherGamesSent(asset: AssetHandle): Promise<string[]> {
  if (!copiedPerGame(asset.meta.kind)) return []
  const stage = new StageStore(asset, await exportStageOf(asset))
  const latest = await stage.latestVersion()
  if (!latest) return []
  const sent = await Promise.all((await gameFolders(asset)).map(async id =>
    await exportTargetId(asset, id) && await bundleExportedAs(stage, latest.version, true, id) !== null ? [id] : []))
  return sent.flat()
}

async function bundleSummary(asset: AssetHandle, target: string | null): Promise<AssetGameInfo['bundle']> {
  const version = await new StageStore(asset, await exportStageOf(asset)).latestVersion()
  if (!version) return
  try {
    const { cuts, blockers } = await selectExportPreview(asset, version, target)
    if (blockers.length) return { blocker: blockers[0] }
    return { cuts: Array.from(cuts, ([name, count]) => ({ name, count })) }
  } catch (error) {
    return { blocker: error instanceof Error ? error.message : String(error) }
  }
}

export async function assetGameState(lib: Library, assetId: string, withBundle = false): Promise<AssetGameInfo> {
  const asset = await openAsset(lib, assetId)
  const state = await assetProfileState(asset)
  const text = profileText(state)
  const palette = paletteWarning(await assetPaletteState(asset))
  const roomWarning = await assetRoomWarning(asset)
  const sentTo = await otherGamesSent(asset)
  const target = await exportTargetId(asset)
  const own = target ? await readPublishedBundle(asset) : null
  const exported = own ? { exportVersion: own.exportJson.exportVersion, at: own.at } : await lastExport(lib, assetId)
  const sent = exported && asset.meta.method === 'pixel' && asset.meta.kind === 'character' ? await lastSentParts(asset, exported.exportVersion) : null
  return {
    ...(withBundle && { bundle: await bundleSummary(asset, target) }),
    gameId: asset.meta.profile?.gameId, profile: text === null ? null : { text, changed: state.state !== 'same' },
    palette, exported: exported && sent ? { ...exported, ...sent } : exported, ...(roomWarning && { roomWarning }),
    ...(sentTo.length > 0 && { sentTo })
  }
}
