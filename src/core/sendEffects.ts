import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { EffectSendEntry, EffectSendOutcome, EffectSendRow } from '../shared/api'
import { EFFECT_VALUES_METHOD } from '../shared/effects/editor'
import type { EffectFile } from '../shared/effects/types'
import { KIND_BUNDLE_FILES, type EffectJson } from '../shared/kinds'
import { openAsset } from './asset'
import { effectSheetSizeIssue } from './effectBakeSheet'
import { publish, publishedVersion, writeExportBundle, type ExportOptions } from './exportBundle'
import { kindExporter } from './kinds/export'
import { libraryPaths, type Library } from './library'
import { readEffectSetFile } from './effectSets'
import { SET_PHASES } from '../shared/effectSets'
import { sha256 } from './hash'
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
      const { issues } = await inspectEffectValues(document, asset, gameId)
      return { ...row, issues }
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
    const { outcome } = await publishEffect(lib, entry, gameId, options)
    return outcome
  } catch (error) {
    return { state: 'failed', error: errorText(error) }
  }
}

async function publishEffect(lib: Library, entry: EffectSendEntry, gameId: string | null, options?: ExportOptions, target?: string) {
  const { asset } = await effectStage(lib, entry)
  return withStageLock(join(asset.dir, '.stage-graph-lock'), async () => {
    const { stage } = await effectStage(lib, entry)
    const latest = await stage.latestVersion()
    if (!latest || entry.version > latest.version) throw new Error('보낼 확정 판을 찾을 수 없습니다.')
    const already = await bundleExportedAs(stage, entry.version, entry.version === latest.version)
    let outcome: EffectSendOutcome = { state: 'skipped' }
    if (already === null) {
      if (asset.meta.method === 'pixel') {
        const row = await inspectEffect(lib, entry, gameId)
        const blockers = row.issues.filter(({ level }) => level === 'block')
        if (blockers.length) throw new Error(blockers.map(({ text }) => text).join(' · '))
      }
      const { exportJson } = await writeExportBundle(lib, entry.assetId, { ...options, exportGameId: gameId }, entry.version)
      outcome = { state: 'sent', exportVersion: exportJson.exportVersion }
    }
    const files: Record<string, string> = {}
    if (target) {
      const dir = libraryPaths.export(lib.root, entry.assetId)
      const bytes = await readFile(join(dir, 'export.json'))
      const manifest = JSON.parse(bytes.toString('utf8')) as { exportVersion: number; files: Record<string, string> }
      if (manifest.exportVersion !== (outcome.state === 'sent' ? outcome.exportVersion : already)) throw new Error('이펙트가 다시 보내졌습니다. 다시 시도해 주세요.')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'export.json'), bytes)
      files['export.json'] = sha256(bytes)
      for (const [path, hash] of Object.entries(manifest.files)) {
        if (!['asset.json', 'effect.json', 'sheet.png'].includes(path)) throw new Error('이펙트의 묶음 파일을 확인해 주세요.')
        const data = await readFile(join(dir, path))
        if (sha256(data) !== hash) throw new Error('이펙트가 다시 보내졌습니다. 다시 시도해 주세요.')
        await writeFile(join(target, path), data)
        files[path] = hash
      }
    }
    return { outcome, files }
  })
}

export async function sendEffectSet(lib: Library, setId: string, entries: EffectSendEntry[], gameId: string | null,
  options?: ExportOptions): Promise<EffectSendOutcome> {
  try {
    const root = libraryPaths.exports(lib.root)
    await mkdir(root, { recursive: true })
    return await withStageLock(join(root, '.effect-set-' + (await readEffectSetFile(lib, setId)).setId + '-lock'), async () => {
      const set = await readEffectSetFile(lib, setId)
      const members = new Map<string, EffectSendEntry>()
      const refs = SET_PHASES.flatMap(phase => set.phases[phase] ?? [])
      if (!refs.length || refs.length !== entries.length ||
        refs.some((ref, i) => ref.assetId !== entries[i]?.assetId || ref.version !== entries[i]?.version)) {
        throw new Error('묶음의 이펙트가 바뀌었습니다. 다시 열어 주세요.')
      }
      for (const { assetId, version } of refs) {
        if (!/^[a-f0-9-]{36}$/.test(assetId)) throw new Error('이펙트 ID를 확인해 주세요.')
        const old = members.get(assetId)
        if (old && old.version !== version) throw new Error('묶음에서 같은 이펙트의 판을 하나로 맞춰 주세요.')
        members.set(assetId, { assetId, version })
      }
      const checks = await inspectEffects(lib, [...members.values()], gameId)
      const blocked = checks.flatMap(row => row.issues.filter(issue => issue.level === 'block'))
      if (blocked.length) throw new Error(blocked.map(issue => issue.text).join(' · '))
      const staging = await mkdtemp(join(root, '.effect-set-'))
      try {
        const files: Record<string, string> = {}
        async function write(path: string, value: unknown) {
          const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n')
          await writeFile(join(staging, path), bytes)
          files[path] = sha256(bytes)
        }
        await write('asset.json', { version: 1, kind: 'effect-set' })
        await write('set.json', { version: 1, phases: Object.fromEntries(SET_PHASES.map(phase => [phase, set.phases[phase]?.assetId ?? null])) })
        for (const [id, entry] of members) {
          const prefix = 'effects/' + id
          const child = await publishEffect(lib, entry, gameId, options, join(staging, prefix))
          for (const [path, hash] of Object.entries(child.files)) files[prefix + '/' + path] = hash
        }
        const final = libraryPaths.export(lib.root, setId)
        const exportVersion = await publishedVersion(final) + 1
        const manifest = { version: 2, libraryId: lib.info.libraryId, assetId: setId, exportVersion,
          exportedAt: new Date().toISOString(), kind: 'effect-set', name: set.name, motions: {}, files,
          profile: null, rig: { body: null, weaponPart: false, hasPartRig: false } }
        await writeFile(join(staging, 'export.json'), JSON.stringify(manifest, null, 2) + '\n')
        await publish(staging, final)
        return { state: 'sent', exportVersion }
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    })
  } catch (error) {
    return { state: 'failed', error: errorText(error) }
  }
}
