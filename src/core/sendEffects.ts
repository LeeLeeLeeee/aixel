import { join } from 'node:path'
import type { EffectSendEntry, EffectSendOutcome, EffectSendRow } from '../shared/api'
import { EFFECT_VALUES_METHOD } from '../shared/effects/editor'
import type { EffectFile } from '../shared/effects/types'
import { KIND_BUNDLE_FILES, type EffectJson } from '../shared/kinds'
import { openAsset } from './asset'
import { effectSheetSizeIssue } from './effectBakeSheet'
import { writeExportBundle, type ExportOptions } from './exportBundle'
import { kindExporter } from './kinds/export'
import type { Library } from './library'
import { effectCheckProfile, inspectEffectValues } from './methods/effectValues/export'
import type { PixelDocument } from './methods/pixel/document'
import { decodePng } from './png'
import { bundleExportedAs, publishedEffectVersion } from './sendToGame'
import { StageStore } from './stage'
import { withStageLock } from './stageLock'
import { exportStageOf } from './stages/kinds'

const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error)

async function effectStage(lib: Library, { assetId, version }: EffectSendEntry) {
  if (!assetId || /[/\\]/.test(assetId) || assetId === '.' || assetId === '..' || !Number.isSafeInteger(version) || version < 1) {
    throw new Error('보낼 이펙트의 에셋과 판 번호를 확인해 주세요.')
  }
  const asset = await openAsset(lib, assetId)
  if (asset.meta.kind !== 'effect') throw new Error('보낼 에셋이 이펙트가 아닙니다.')
  const stage = new StageStore(asset, await exportStageOf(asset))
  return { asset, stage }
}

async function inspectFrameEffect(stage: StageStore<PixelDocument>, version: number, gameId: string | null) {
  const { asset } = stage
  const exporter = kindExporter(asset)
  if (!exporter) throw new Error('이 방식으로 만든 이펙트는 보낼 수 없습니다.')
  const out = await exporter(asset, await stage.readVersion(version))
  const json = out.files.find(({ path }) => path === KIND_BUNDLE_FILES.effect.json)
  const png = out.files.find(({ path }) => path === KIND_BUNDLE_FILES.effect.sheet)
  if (!json || !png) throw new Error('이펙트 시트를 찾을 수 없습니다.')
  const { sheet } = JSON.parse(Buffer.from(json.bytes).toString('utf8')) as EffectJson
  const profile = await effectCheckProfile(asset, gameId)
  const palette = new Set(profile?.colors?.map((color) => color.toLowerCase()))
  const issues: EffectSendRow['issues'] = []
  const sizeIssue = effectSheetSizeIssue(sheet, profile?.referenceHeight)
  if (sizeIssue) issues.push(sizeIssue)
  if (palette.size) {
    const { data } = decodePng(Buffer.from(png.bytes))
    const outside = new Set<string>()
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue
      const color = '#' + ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]).toString(16).padStart(6, '0')
      if (!palette.has(color)) outside.add(color)
    }
    if (outside.size) issues.push({ level: 'block', text: `팔레트 밖 색 ${outside.size}개가 있습니다. 프레임 그림에서 색을 고쳐 주세요.` })
  }
  return { sheet, issues }
}

async function inspectEffect(lib: Library, entry: EffectSendEntry, gameId: string | null): Promise<EffectSendRow> {
  const row: EffectSendRow = {
    ...entry, name: entry.assetId, valueEffect: false, latestVersion: null, newerPublishedVersion: null,
    alreadySent: false, sheet: null, issues: []
  }
  try {
    const { asset, stage } = await effectStage(lib, entry)
    row.name = asset.meta.name
    row.valueEffect = asset.meta.method === EFFECT_VALUES_METHOD
    row.latestVersion = (await stage.latestVersion())?.version ?? null
    if (!row.latestVersion) throw new Error('확정한 판이 없습니다. 편집에서 보낼 판을 먼저 확정해 주세요.')
    if (entry.version > row.latestVersion) throw new Error('확정한 판을 찾을 수 없습니다. 편집에서 판을 다시 골라 주세요.')
    row.alreadySent = await bundleExportedAs(stage, entry.version, entry.version === row.latestVersion) !== null
    if (row.alreadySent) return row
    if (entry.version < row.latestVersion) {
      const published = await publishedEffectVersion(stage)
      if (published !== null && published > entry.version) row.newerPublishedVersion = published
    }
    if (row.valueEffect) {
      const { document } = await new StageStore<EffectFile>(asset, stage.stageId).readVersion(entry.version)
      const { spec, issues } = await inspectEffectValues(document, asset, gameId)
      return { ...row, sheet: spec, issues }
    }
    return { ...row, ...await inspectFrameEffect(new StageStore<PixelDocument>(asset, stage.stageId), entry.version, gameId) }
  } catch (error) {
    row.issues.push({ level: 'block', text: errorText(error) })
    return row
  }
}

export async function inspectEffects(lib: Library, entries: EffectSendEntry[], gameId: string | null): Promise<EffectSendRow[]> {
  const versionsByAsset = new Map<string, Set<number>>()
  const rows: EffectSendRow[] = []
  for (const entry of entries) {
    const versions = versionsByAsset.get(entry.assetId) ?? new Set<number>()
    if (versions.has(entry.version)) continue
    versions.add(entry.version)
    versionsByAsset.set(entry.assetId, versions)
    rows.push(await inspectEffect(lib, entry, gameId))
  }
  const pending = new Map<string, number>()
  for (const row of rows) {
    if (!row.alreadySent) pending.set(row.assetId, (pending.get(row.assetId) ?? 0) + 1)
  }
  for (const row of rows) {
    if (!row.alreadySent && (pending.get(row.assetId) ?? 0) > 1) {
      row.issues.push({ level: 'block', text: '한 이펙트의 여러 판이 들어 있습니다. 묶음 편집에서 같은 판을 골라 주세요.' })
    }
  }
  return rows
}

export async function sendEffect(
  lib: Library, entry: EffectSendEntry, gameId: string | null, options?: ExportOptions
): Promise<EffectSendOutcome> {
  try {
    const { asset } = await effectStage(lib, entry)
    return await withStageLock(join(asset.dir, '.stage-graph-lock'), async () => {
      const { stage } = await effectStage(lib, entry)
      const latest = await stage.latestVersion()
      if (!latest || entry.version > latest.version) throw new Error('보낼 확정 판을 찾을 수 없습니다.')
      if (await bundleExportedAs(stage, entry.version, entry.version === latest.version) !== null) return { state: 'skipped' }
      if (asset.meta.method === 'pixel') {
        const row = await inspectEffect(lib, entry, gameId)
        const blockers = row.issues.filter(({ level }) => level === 'block')
        if (blockers.length) throw new Error(blockers.map(({ text }) => text).join(' · '))
      }
      const { exportJson } = await writeExportBundle(lib, entry.assetId, { ...options, exportGameId: gameId }, entry.version)
      return { state: 'sent', exportVersion: exportJson.exportVersion }
    })
  } catch (error) {
    return { state: 'failed', error: errorText(error) }
  }
}
