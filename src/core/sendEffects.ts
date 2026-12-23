import type { ErrorPoint } from '../shared/errors'
import { renderFrame, PREVIEW_KINDS } from './methods/pixel/render'
import { CodedError } from './errorCauses'
import { SendCheckError, type SendLocation } from './sendCheckError'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { EffectSendEntry, EffectSendOutcome, EffectSendRow, LayeredEffectSendInfo } from '../shared/api'
import { EFFECT_VALUES_METHOD } from '../shared/effects/editor'
import type { EffectFile } from '../shared/effects/types'
import { KIND_BUNDLE_FILES, type EffectJson } from '../shared/kinds'
import { openAsset } from './asset'
import { effectMethodFor } from './effectAssets'
import { bakeLayeredEffectAsset, gameGrid, layeredEffectProblems } from './layeredBake'
import { effectSheetSizeIssue } from './effectBakeSheet'
import { publish, publishedVersion, readPublishedBundle, writeExportBundle, type ExportOptions } from './exportBundle'
import { kindExporter } from './kinds/export'
import { gameExportDir } from './gameExport'
import { libraryPaths, readProfile, type Library } from './library'
import { readEffectSetFile, recordEffectSetSent, setGameId } from './effectSets'
import { SET_PHASES } from '../shared/effectSets'
import { exists } from './fsx'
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

async function inspectFrameEffect(stage: StageStore<PixelDocument>, version: number, gameId: string | null, locate?: (details: SendLocation) => void) {
  const { asset } = stage
  const exporter = kindExporter(asset)
  if (!exporter) throw new Error('이 방식으로 만든 이펙트는 보낼 수 없습니다.')
  const saved = await stage.readVersion(version)
  const out = await exporter(asset, saved)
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
    const picturePng = Buffer.from(png.bytes)
    const { data, width } = decodePng(picturePng)
    const outside = new Set<string>()
    let cut: number | undefined
    let cellCount = 0
    const cells: ErrorPoint[] = []
    let owners: Int32Array | undefined
    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue
      const color = '#' + ((data[i] << 16) | (data[i + 1] << 8) | data[i + 2]).toString(16).padStart(6, '0')
      if (!palette.has(color)) {
        outside.add(color)
        if (locate) {
          const x = (i / 4) % width
          const index = Math.floor(x / sheet.frameWidth)
          cut ??= index
          if (cut === index) {
            const y = Math.floor(i / 4 / width)
            owners ??= new Int32Array(sheet.frameWidth * sheet.frameHeight)
            owners[y * sheet.frameWidth + x % sheet.frameWidth] = -1
            cellCount++
            if (cells.length < 256) cells.push({ x, y })
          }
        }
      }
    }
    if (locate && cut !== undefined && owners) {
      const doc = saved.document
      const frameId = doc.frames[cut].id
      const bounds = { x: cut * sheet.frameWidth, y: 0, w: sheet.frameWidth, h: sheet.frameHeight }
      const local = cells.map(({ x, y }) => ({ x: x - bounds.x, y }))
      const ownerByCell = owners
      await renderFrame(doc, { blobs: asset.blobs }, frameId, PREVIEW_KINDS, true, undefined, (layerIndex, image, dx, dy) => {
        // The compositor visits back to front. The last opaque pixel owns the cell.
        for (let y = Math.max(0, dy); y < Math.min(bounds.h, dy + image.height); y++) {
          for (let x = Math.max(0, dx); x < Math.min(bounds.w, dx + image.width); x++) {
            const index = y * bounds.w + x
            if (ownerByCell[index] && image.data[((y - dy) * image.width + x - dx) * 4 + 3]) {
              ownerByCell[index] = layerIndex + 1
            }
          }
        }
      })
      let ownerIndex = 0
      for (const index of ownerByCell) {
        if (!index) continue
        if (index < 0 || (ownerIndex && ownerIndex !== index)) {
          ownerIndex = 0
          break
        }
        ownerIndex = index
      }
      const owner = doc.layers[ownerIndex - 1]
      locate({
        target: { layerLabel: owner?.name, cutLabel: `${cut + 1}번째 컷` },
        location: { spot: { frameId, layerId: owner?.id, cells: local }, picture: { bounds, cells, cellCount, sheetBounds: bounds } },
        picturePng
      })
    }
    if (outside.size) issues.push({ level: 'block', text: `팔레트 밖 색 ${outside.size}개가 있습니다. 프레임 그림에서 색을 고쳐 주세요.` })
  }
  return { sheet, issues }
}

/** Files an effect bundle may hold: the frame effect's sheet, or a layered effect's `layers/<id>.png` (m38 5-1). */
const EFFECT_FILE = /^(asset\.json|effect\.json|sheet\.png|layers\/[a-z][a-z0-9-]{0,31}\.png)$/

/**
 * M38 4-4: a layered effect baked as it would go to `gameId`. Its `effect.json` is read once more with the game's rules
 * against the PNG sizes as written; the rows say what goes as sheets and as value layers, colours snapped while
 * baking, the id and 4096 checks, and the time a fixed-time layer really shows.
 */
export async function inspectLayeredEffect(stage: StageStore<PixelDocument>, version: number, gameId: string | null, locate?: (details: SendLocation) => void) {
  const { document } = await stage.readVersion(version)
  const baked = await bakeLayeredEffectAsset(stage.asset, document, gameId, true, !!locate)
  if (baked.failure) locate?.(baked.failure)
  const issues: EffectSendRow['issues'] = baked.issues.map((text) => ({ level: 'block', text }))
  if (!issues.length) {
    const sizes = new Map(baked.files.map(({ path, bytes }) => {
      const { width, height } = decodePng(bytes)
      return [path, { width, height }] as const
    }))
    for (const text of layeredEffectProblems(baked.effect, sizes)) issues.push({ level: 'block', text })
  }
  const checks: LayeredEffectSendInfo['checks'] = []
  if (!issues.length) {
    checks.push(baked.colors.length ? { level: 'pass', text: '칠한 칸과 입력 색이 모두 게임 팔레트 안' }
      : { level: 'note', text: '검사 기준 게임과 에셋에 팔레트가 없어 그린 색 그대로 보냄' })
    if (baked.adjusted.length) {
      const count = baked.adjusted.reduce((sum, { count }) => sum + count, 0)
      checks.push({
        level: 'changed', text: `굽다가 생긴 섞인 색 ${count}칸을 팔레트의 가장 가까운 색으로 바꿈 (${baked.adjusted.map(({ name }) => name).join(', ')})`,
        pictures: baked.adjusted.flatMap(({ name, picture }) => picture ? [{ name, picture }] : [])
      })
    }
    if (baked.resolved.length) {
      checks.push({ level: 'changed', text: `검사 기준 게임에 팔레트가 없어 게임 팔레트 색을 실제 색으로 바꿔 보냄 (${baked.resolved.join(', ')})` })
    }
    if (baked.recolored.length) {
      checks.push({ level: 'changed', text: `값 레이어 입력 색을 팔레트의 가장 가까운 색으로 바꿈 (${baked.recolored.join(' · ')})` })
    }
    checks.push({ level: 'pass', text: '레이어 이름표가 게임 규칙에 맞음 (영문 소문자로 시작)' })
    const biggest = [...baked.sheets].sort((a, b) => {
      const ga = gameGrid(a)
      const gb = gameGrid(b)
      return gb.width * gb.height - ga.width * ga.height
    })[0]
    if (biggest) {
      checks.push({ level: 'pass', text: `구운 시트가 4096 × 4096 안 · 가장 큰 것 ${biggest.name} ${biggest.frameCount}컷 ${biggest.frameWidth} × ${biggest.frameHeight}` })
    } else {
      checks.push({ level: 'note', text: '그림 시트가 없어 값 이펙트로 보냅니다' })
    }
    for (const text of baked.notes) checks.push({ level: 'note', text })
    if (baked.valueLayers.length) {
      checks.push({ level: 'note', text: `한 번 터지는 값 레이어 ${baked.valueLayers.length}개는 값 그대로 보내고 game-workbench가 굽습니다` })
    }
  }
  for (const name of baked.emptyLayers) checks.push({ level: 'note', text: `${name}: 그림 없음 · 보내지 않음` })
  const layered: LayeredEffectSendInfo = {
    sheets: baked.sheets.map(({ name, frameCount }) => ({ name, frameCount })), values: baked.valueLayers, checks
  }
  return { sheet: null, layered, issues }
}

async function inspectEffect(lib: Library, entry: EffectSendEntry, gameId: string | null, locate?: (details: SendLocation) => void): Promise<EffectSendRow> {
  const row: EffectSendRow = {
    ...entry, name: entry.assetId, valueEffect: false, latestVersion: null, newerPublishedVersion: null,
    alreadySent: false, sentBefore: false, sheet: null, issues: []
  }
  try {
    const { asset, stage } = await effectStage(lib, entry)
    row.sentBefore = await readPublishedBundle(asset, gameId) !== null
    row.name = asset.meta.name
    row.valueEffect = asset.meta.method === EFFECT_VALUES_METHOD
    row.latestVersion = (await stage.latestVersion())?.version ?? null
    if (!row.latestVersion) throw new Error('확정한 판이 없습니다. 편집에서 보낼 판을 먼저 확정해 주세요.')
    if (entry.version > row.latestVersion) throw new Error('확정한 판을 찾을 수 없습니다. 편집에서 판을 다시 골라 주세요.')
    row.alreadySent = await bundleExportedAs(stage, entry.version, entry.version === row.latestVersion, gameId) !== null
    if (row.alreadySent) return row
    if (entry.version < row.latestVersion) {
      const published = await publishedEffectVersion(stage, gameId)
      if (published !== null && published > entry.version) row.newerPublishedVersion = published
    }
    if (row.valueEffect) {
      const { document } = await new StageStore<EffectFile>(asset, stage.stageId).readVersion(entry.version)
      const { issues, layered } = await inspectEffectValues(document, asset, gameId)
      return { ...row, issues, layered }
    }
    const atStage = locate && ((details: SendLocation) => {
      const { assetId, version } = entry
      const versionId = String(version)
      const stageId = stage.stageId
      const { frameId, layerId } = details.location?.spot ?? {}
      locate({ ...details, target: { ...details.target, assetId, stageId, versionId, gameId: gameId ?? undefined },
        location: { ...details.location, place: { assetId, stageId, versionId, frameId, layerId } } })
    })
    const pixelStage = new StageStore<PixelDocument>(asset, stage.stageId)
    if (await effectMethodFor(asset) === 'layers') return { ...row, ...await inspectLayeredEffect(pixelStage, entry.version, gameId, atStage) }
    return { ...row, ...await inspectFrameEffect(pixelStage, entry.version, gameId, atStage) }
  } catch (error) {
    row.issues.push({ level: 'block', text: errorText(error) })
    return row
  }
}

export async function inspectEffects(lib: Library, entries: EffectSendEntry[], gameId: string | null, locate?: (details: SendLocation) => void): Promise<EffectSendRow[]> {
  const versionsByAsset = new Map<string, Set<number>>()
  const rows: EffectSendRow[] = []
  for (const entry of entries) {
    const versions = versionsByAsset.get(entry.assetId) ?? new Set<number>()
    if (versions.has(entry.version)) continue
    versions.add(entry.version)
    versionsByAsset.set(entry.assetId, versions)
    rows.push(await inspectEffect(lib, entry, gameId, locate))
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
  lib: Library, entry: EffectSendEntry, gameId: string | null, options?: ExportOptions, onFailure?: (error: unknown) => void
): Promise<EffectSendOutcome> {
  try {
    const { outcome } = await publishEffect(lib, entry, gameId, options)
    return outcome
  } catch (error) {
    onFailure?.(error)
    return { state: 'failed', error: errorText(error) }
  }
}

async function publishEffect(lib: Library, entry: EffectSendEntry, gameId: string | null, options?: ExportOptions, target?: string) {
  const { asset } = await effectStage(lib, entry)
  return withStageLock(join(asset.dir, '.stage-graph-lock'), async () => {
    const { stage } = await effectStage(lib, entry)
    const latest = await stage.latestVersion()
    if (!latest || entry.version > latest.version) throw new Error('보낼 확정 판을 찾을 수 없습니다.')
    const already = await bundleExportedAs(stage, entry.version, entry.version === latest.version, gameId)
    let outcome: EffectSendOutcome = { state: 'skipped' }
    if (already === null) {
      if (asset.meta.method === 'pixel') {
        let details: SendLocation | undefined
        const row = await inspectEffect(lib, entry, gameId, (location) => { details ??= location })
        const blockers = row.issues.filter(({ level }) => level === 'block')
        if (blockers.length) throw new SendCheckError(blockers.map(({ text }) => text).join(' · '), details)
      }
      const { exportJson } = await writeExportBundle(lib, entry.assetId, { ...options, exportGameId: gameId }, entry.version)
      outcome = { state: 'sent', exportVersion: exportJson.exportVersion }
    }
    const files: Record<string, string> = {}
    if (target) {
      const bundle = await readPublishedBundle(asset, gameId)
      if (!bundle) throw new Error('받는 게임에 보낸 이펙트를 찾을 수 없습니다.')
      const { dir } = bundle
      const bytes = await readFile(join(dir, 'export.json'))
      const manifest = JSON.parse(bytes.toString('utf8')) as { exportVersion: number; files: Record<string, string> }
      if (manifest.exportVersion !== (outcome.state === 'sent' ? outcome.exportVersion : already)) throw new Error('이펙트가 다시 보내졌습니다. 다시 시도해 주세요.')
      await mkdir(target, { recursive: true })
      await writeFile(join(target, 'export.json'), bytes)
      files['export.json'] = sha256(bytes)
      for (const [path, hash] of Object.entries(manifest.files)) {
        if (!EFFECT_FILE.test(path)) throw new Error('이펙트의 묶음 파일을 확인해 주세요.')
        const data = await readFile(join(dir, path))
        if (sha256(data) !== hash) throw new Error('이펙트가 다시 보내졌습니다. 다시 시도해 주세요.')
        await mkdir(dirname(join(target, path)), { recursive: true })
        await writeFile(join(target, path), data)
        files[path] = hash
      }
    }
    return { outcome, files }
  })
}

export async function effectSetExportFolder(lib: Library, setId: string, gameId?: string | null): Promise<string> {
  const set = await readEffectSetFile(lib, setId)
  const target = gameId && gameId !== await setGameId(lib, set.phases) ? gameId : null
  const dir = gameExportDir(lib.root, set.setId, target)
  if (!await exists(join(dir, 'export.json'))) throw new Error('받는 게임에 보낸 묶음이 없습니다.')
  return dir
}

export async function sendEffectSet(lib: Library, setId: string, entries: EffectSendEntry[], gameId: string | null,
  options?: ExportOptions, onFailure?: (error: unknown) => void): Promise<EffectSendOutcome> {
  try {
    const exports = libraryPaths.exports(lib.root)
    await mkdir(exports, { recursive: true })
    return await withStageLock(join(exports, '.effect-set-' + (await readEffectSetFile(lib, setId)).setId + '-lock'), async () => {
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
      let details: SendLocation | undefined
      const checks = await inspectEffects(lib, [...members.values()], gameId, (location) => { details ??= location })
      const blocked = checks.flatMap(row => row.issues.filter(issue => issue.level === 'block'))
      if (blocked.length) throw new SendCheckError(blocked.map(issue => issue.text).join(' · '), details)
      const target = gameId && gameId !== await setGameId(lib, set.phases) ? gameId : null
      const targetProfile = target ? await readProfile(lib, target).then(({ gameId, version }) => ({ gameId, version })) : null
      const final = gameExportDir(lib.root, setId, target)
      const root = dirname(final)
      await mkdir(root, { recursive: true })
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
        const exportVersion = Math.max(await publishedVersion(final), target ? await publishedVersion(gameExportDir(lib.root, setId)) : 0) + 1
        const manifest = { version: 2, libraryId: lib.info.libraryId, assetId: setId, exportVersion,
          exportedAt: new Date().toISOString(), kind: 'effect-set', name: set.name, motions: {}, files,
          profile: null, ...(targetProfile && { targetProfile }), rig: { body: null, weaponPart: false, hasPartRig: false } }
        await writeFile(join(staging, 'export.json'), JSON.stringify(manifest, null, 2) + '\n')
        if (targetProfile && (await readProfile(lib, targetProfile.gameId)).version !== targetProfile.version) {
          throw new Error('받는 게임 프로필이 바뀌었습니다. 다시 보내 주세요.')
        }
        await publish(staging, final)
        if (!target) await recordEffectSetSent(lib, set.setId, exportVersion, set.phases).catch((cause: unknown) => {
          throw new CodedError(errorText(cause), 'send-state', { cause })
        })
        return { state: 'sent', exportVersion }
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    })
  } catch (error) {
    onFailure?.(error)
    return { state: 'failed', error: errorText(error) }
  }
}
