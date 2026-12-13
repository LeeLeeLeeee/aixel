import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import { sameFinish } from '../shared/finish'
import { EFFECT_VALUES_METHOD } from '../shared/effects/editor'
import type { AssetGameInfo } from '../shared/api'
import { roomCompatibilityWarning } from '../shared/profileCompatibility'
import { openAsset, type AssetHandle } from './asset'
import { bundleDirections, pendingExport, publishedVersion, writeExportBundle, type ExportOptions } from './exportBundle'
import { sentFinish } from './exportFinish'
import { asInt, asRecord } from './json'
import { exists, readJson } from './fsx'
import { bakeLayeredProp } from './layeredBake'
import { PAINT_METHOD } from './methods/paint'
import { readPaintSettings } from './methods/paint/settings'
import type { PixelDocument } from './methods/pixel/document'
import { pngUrl } from './stages/pictures'
import type { LayeredSendPreview } from '../shared/layered/types'
import { libraryPaths, assetProfileState, paletteWarning, profileText, readProfile, type Library } from './library'
import { assetPaletteState } from './palette'
import { exportStageOf, readKindRequest, readTileRequest } from './stages/kinds'
import { findMotions } from './stages/motions'
import { getMethod } from './method'
import { DIRECTION_WORDS } from '../shared/rig'
import { StageStore } from './stage'
import { withStageLock } from './stageLock'

/**
 * The export bundle version a confirmed version went out as (`stages/<id>/exported/v<N>.json`), or null.
 * A bundle published just before the app stopped counts too; the next send writes its missing mark.
 */
export async function exportedAs(stage: StageStore, version: number): Promise<number | null> {
  const pending = await pendingExport(stage.asset.lib, stage.asset.meta.assetId, stage.dir)
  if (pending?.version === version) return pending.exportVersion
  return markedExport(stage, version)
}

async function markedExport(stage: StageStore, version: number): Promise<number | null> {
  const path = join(stage.dir, 'exported', `v${version}.json`)
  if (await exists(path)) return asInt(asRecord(await readJson(path), 'exported').exportVersion, 'exportVersion', 1)
  return null
}

/** The confirmed effect version that produced the bundle currently in exports/. */
export async function publishedEffectVersion(stage: StageStore): Promise<number | null> {
  const { lib, meta: { assetId } } = stage.asset
  const published = await publishedVersion(libraryPaths.export(lib.root, assetId))
  if (!published) return null
  const pending = await pendingExport(lib, assetId, stage.dir)
  if (pending?.exportVersion === published) return pending.version
  for (const version of (await stage.listVersions()).reverse()) {
    if (await markedExport(stage, version) === published) return version
  }
  return null
}

/** A replaced effect bundle, new motions or changed finish settings can make a confirmed version sendable again. */
export async function bundleExportedAs(stage: StageStore, version: number, newest: boolean): Promise<number | null> {
  const { lib, meta } = stage.asset
  const sent = await exportedAs(stage, version)
  if (sent === null) return null
  if (meta.kind === 'effect') {
    const dir = libraryPaths.export(lib.root, meta.assetId)
    if (await publishedVersion(dir) !== sent) return null
    if (meta.method === EFFECT_VALUES_METHOD && await exists(join(dir, 'sheet.png'))) return null
  }
  // M41: turning motion off or on moves the send between 05 and 06; a version whose bundle another stage replaced goes again.
  if (meta.kind === 'tileset' && await publishedVersion(libraryPaths.export(lib.root, meta.assetId)) !== sent) return null
  if (!newest || meta.method !== 'pixel' || stage.stageId !== await exportStageOf(stage.asset)) return sent
  const finish = await sentFinish(stage.asset)
  if (finish !== undefined && !sameFinish(finish, stage.asset.meta.finish)) return null
  const pending = await pendingExport(stage.asset.lib, stage.asset.meta.assetId, stage.dir)
  for (const { stage: motion, latest } of await findMotions(stage.asset)) {
    if (!latest) continue
    const marked = pending?.motions?.[motion.stageId]?.version === latest.version
      ? pending.exportVersion : await exportedAs(motion, latest.version)
    if (marked !== sent) return null
  }
  const directions = await bundleDirections(stage.asset, await stage.readVersion(version))
  if (directions && pending?.motions?.[directions.stageId]?.version !== directions.version &&
      await exportedAs(new StageStore(stage.asset, directions.stageId), directions.version) !== sent) return null
  return sent
}

/**
 * 게임에 보내기: the whole asset at its newest confirmed version of the export stage becomes the next bundle version.
 * `version` is the confirmed version the person saw; a newer one confirmed meanwhile, or one already sent, is refused.
 * Runs under the stage graph lock so a confirm cannot land halfway.
 */
export async function sendToGame(lib: Library, assetId: string, version: number, options?: Pick<ExportOptions, 'resourceRoot' | 'pythonPath' | 'exportGameId'>): Promise<{ version: number; exportVersion: number; olderSourceMotions?: string[] }> {
  const first = await openAsset(lib, assetId)
  return withStageLock(join(first.dir, '.stage-graph-lock'), async () => {
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore(asset, await exportStageOf(asset))
    const latest = await stage.latestVersion()
    if (!latest) throw new Error('확정한 판이 없어 게임에 보낼 수 없습니다. 먼저 확정해 주세요.')
    if (latest.version !== version) {
      throw new Error(`보내려던 사이 ${latest.version}판이 확정됐습니다. 화면을 보고 다시 보내 주세요.`)
    }
    const sent = await bundleExportedAs(stage, version, true)
    if (sent !== null) throw new Error(`${version}판은 이미 게임에 보냈습니다 (${sent}번째 보냄).`)
    const { exportJson, olderSourceMotions } = await writeExportBundle(lib, assetId, options, version)
    return { version, exportVersion: exportJson.exportVersion, ...(olderSourceMotions.length ? { olderSourceMotions } : {}) }
  })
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
  if (!gameId || (kind !== 'prop' && kind !== 'material' && kind !== 'tileset' && kind !== 'wall')) return null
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
  const path = join(libraryPaths.export(lib.root, assetId), 'export.json')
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
  for (const stageId of new Set([await exportStageOf(asset), getMethod(asset.meta.method).exportStage])) {
    const base = await sentIn(new StageStore(asset, stageId))
    if (base !== null) {
      parts.push({ label: '기준 그림', version: base })
      break
    }
  }
  const newer: string[] = []
  // 리뷰 4: a direction's motion is listed by its own 판 too, named as people read it (「걷기 · 왼쪽 위」).
  const motions = (await findMotions(asset)).sort((a, b) => Number(!!a.settings.dir) - Number(!!b.settings.dir))
  for (const { stage, settings, latest } of motions) {
    const label = settings.dir && settings.of ? `${settings.of} · ${DIRECTION_WORDS[settings.dir]}` : settings.request.name
    const version = await sentIn(stage)
    if (version !== null) parts.push({ label, version })
    if (latest && (version === null || latest.version > version)) newer.push(label)
  }
  return { parts, newer }
}

export async function assetGameState(lib: Library, assetId: string): Promise<AssetGameInfo> {
  const asset = await openAsset(lib, assetId)
  const state = await assetProfileState(asset)
  const text = profileText(state)
  const palette = paletteWarning(await assetPaletteState(asset))
  const roomWarning = await assetRoomWarning(asset)
  const exported = await lastExport(lib, assetId)
  const sent = exported && asset.meta.method === 'pixel' && asset.meta.kind === 'character' ? await lastSentParts(asset, exported.exportVersion) : null
  return {
    gameId: asset.meta.profile?.gameId, profile: text === null ? null : { text, changed: state.state !== 'same' },
    palette, exported: exported && sent ? { ...exported, ...sent } : exported, ...(roomWarning && { roomWarning })
  }
}
