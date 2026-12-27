import { mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  palettePictureStageIds, type AssetPaletteSnapshot, type AssetPaletteState, type LibraryPalette,
  type PaletteColorUsage, type PaletteDeleteResult, type PaletteEdit, type PaletteListItem, type PaletteSavePreview, type PaletteUsage
} from '../shared/palettes'
import { DIRECTIONS_STAGE } from '../shared/rig'
import { configurationNumbers, configurationRoot, openAsset, type AssetHandle } from './asset'
import { renderVariantArt } from './colorVariantArt'
import { readColorVariant } from './colorVariantFiles'
import { readJson, writeFileAtomic, writeJsonAtomic, type WriteHooks } from './fsx'
import { asArray, asInt, asRecord, asString } from '../shared/json'
import { libraryPaths, listAssetIds, listProfiles, type Library } from './library'
import { listMethods } from './method'
import type { PixelDocument } from './methods/pixel/document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from './methods/pixel/render'
import { parsePaletteId, parsePaletteRef } from './paletteRef'
import { isHexColor, parseHex, pixelAt } from './png'
import { StageStore } from './stage'
import { withStageLock } from './stageLock'
import { bundleStage, stageGraph } from './stages/kinds'

/** Reads palette colours from a GIMP `.gpl` file or a JSON file (`{ palette: { colors } }`, `{ colors }` or an array). */
export async function readPaletteFile(path: string): Promise<string[]> {
  const text = await readFile(path, 'utf8')
  const colors = path.toLowerCase().endsWith('.gpl') ? parseGpl(text) : parseJsonPalette(JSON.parse(text) as unknown)
  if (colors.length === 0) throw new Error(`팔레트에 색이 없습니다: ${path}`)
  return [...new Set(colors)]
}

function parseGpl(text: string): string[] {
  const colors: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s+(.*))?$/.exec(line)
    if (!m || /^transparent\b/i.test(m[4] ?? '')) continue
    const rgb = m.slice(1, 4).map(Number)
    if (rgb.some((value) => value > 255)) continue
    colors.push(`#${rgb.map((value) => value.toString(16).padStart(2, '0')).join('')}`)
  }
  return colors
}

function parseJsonPalette(value: unknown): string[] {
  const list = Array.isArray(value) ? value : pickColors(asRecord(value, '팔레트 JSON'))
  return asArray(list, '팔레트 colors').map((c, i) => {
    const lower = typeof c === 'string' ? c.toLowerCase() : c
    if (!isHexColor(lower)) throw new Error(`팔레트 colors[${i}]가 #rrggbb 꼴이 아닙니다`)
    return lower
  })
}

function pickColors(raw: Record<string, unknown>): unknown {
  if (raw.palette !== undefined) return asRecord(raw.palette, '팔레트 JSON palette').colors
  return raw.colors
}

const paletteDir = (lib: Library): string => libraryPaths.palettes(lib.root)
const currentPath = (lib: Library, id: string): string => join(paletteDir(lib), `${id}.json`)
const archiveDir = (lib: Library, id: string): string => join(paletteDir(lib), id)
const archivePath = (lib: Library, id: string, version: number): string => join(archiveDir(lib, id), `v${version}.json`)

async function readOptionalJson(path: string): Promise<unknown> {
  try {
    return await readJson(path)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined
    throw error
  }
}

function paletteName(value: unknown): string {
  const name = asString(value, '팔레트 이름').trim()
  if (!name) throw new Error('팔레트 이름을 적어 주세요.')
  return name
}

function paletteColors(value: unknown): string[] {
  const colors = asArray(value, '팔레트 색').map((color) => typeof color === 'string' ? color.toLowerCase() : color)
  if (colors.length < 2 || colors.length > 256) throw new Error('팔레트에는 색을 2–256개 넣어 주세요.')
  if (!colors.every(isHexColor)) throw new Error('팔레트 색은 #rrggbb 꼴로 넣어 주세요.')
  if (new Set(colors).size !== colors.length) throw new Error('팔레트에 같은 색이 두 번 들어 있습니다.')
  return colors
}

function parsePalette(value: unknown, id: string): LibraryPalette {
  const raw = asRecord(value, '팔레트')
  if (raw.schemaVersion !== 1) throw new Error('팔레트의 저장 형식 판을 읽을 수 없습니다.')
  const ref = parsePaletteRef(raw)
  if (ref.paletteId !== id) throw new Error(`팔레트 ID가 파일 이름 ${id}와 다릅니다.`)
  return {
    schemaVersion: 1,
    ...ref,
    name: paletteName(raw.name),
    colors: paletteColors(raw.colors),
    updatedAt: asString(raw.updatedAt, '팔레트 updatedAt')
  }
}

async function readCurrent(lib: Library, id: string): Promise<LibraryPalette | null> {
  const raw = await readOptionalJson(currentPath(lib, parsePaletteId(id)))
  return raw === undefined ? null : parsePalette(raw, id)
}

export async function readPalette(lib: Library, id: string, version?: number): Promise<LibraryPalette> {
  const current = await readCurrent(lib, id)
  if (!current) throw new Error(`팔레트 ${id}을 찾을 수 없습니다.`)
  if (version === undefined) return current
  const selected = asInt(version, '팔레트 판 번호', 1)
  // A save can leave an archive on disk before its version becomes visible.
  const raw = selected <= current.version ? await readOptionalJson(archivePath(lib, id, selected)) : undefined
  if (raw === undefined) throw new Error(`팔레트 ${id}의 v${selected}을 찾을 수 없습니다.`)
  const archived = parsePalette(raw, id)
  if (archived.version !== selected) throw new Error(`팔레트 판 번호가 파일 이름 v${selected}과 다릅니다.`)
  return archived
}

async function withPaletteLock<T>(lib: Library, work: () => Promise<T>): Promise<T> {
  const dir = paletteDir(lib)
  await mkdir(dir, { recursive: true })
  return withStageLock(join(dir, '.lock'), work)
}

async function writePaletteVersion(lib: Library, palette: LibraryPalette, hooks?: WriteHooks): Promise<void> {
  await writeJsonAtomic(archivePath(lib, palette.paletteId, palette.version), palette, hooks)
  await writeJsonAtomic(currentPath(lib, palette.paletteId), palette, hooks)
}

export async function createPalette(lib: Library, name: string, colors = ['#000000', '#ffffff']): Promise<LibraryPalette> {
  const edit = { name: paletteName(name), colors: paletteColors(colors) }
  const slug = edit.name.normalize('NFKC').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{N}]+/gu, '-')
  const base = [...slug].slice(0, 60).join('').replace(/^-+|-+$/g, '') || 'palette'
  return withPaletteLock(lib, async () => {
    const used = new Set((await readdir(paletteDir(lib))).map((file) => file.toLowerCase().normalize('NFC')))
    let id = base
    for (let suffix = 2; used.has(id) || used.has(`${id}.json`); suffix++) id = `${base}-${suffix}`
    const palette: LibraryPalette = { schemaVersion: 1, paletteId: id, ...edit, version: 1, updatedAt: new Date().toISOString() }
    await writePaletteVersion(lib, palette)
    return palette
  })
}

function changedColors(before: string[], after: string[]): number {
  let changed = 0
  for (let index = 0; index < Math.max(before.length, after.length); index++) {
    if (before[index] !== after[index]) changed++
  }
  return changed
}

function hasRemovedColor(snapshot: string[], available: ReadonlySet<string>): boolean {
  return snapshot.some((color) => !available.has(color))
}

export async function previewPaletteSave(lib: Library, id: string, edit: PaletteEdit): Promise<PaletteSavePreview> {
  paletteName(edit.name)
  const colors = paletteColors(edit.colors)
  const current = await readPalette(lib, id)
  const changes = changedColors(current.colors, colors)
  const { assets } = usageFor(await readPaletteUses(lib), id)
  const available = new Set(colors)
  const assetCount = assets.filter((asset) => hasRemovedColor(asset.colors, available)).length
  return { fromVersion: current.version, toVersion: current.version + Number(changes > 0), changedColors: changes, assetCount }
}

export async function savePalette(lib: Library, id: string, edit: PaletteEdit, hooks?: WriteHooks): Promise<LibraryPalette> {
  const name = paletteName(edit.name)
  const colors = paletteColors(edit.colors)
  return withPaletteLock(lib, async () => {
    const current = await readPalette(lib, id)
    const changes = changedColors(current.colors, colors)
    if (!changes && current.name === name) return current
    const next = { ...current, name, colors, version: current.version + Number(changes > 0), updatedAt: new Date().toISOString() }
    if (changes) await writePaletteVersion(lib, next, hooks)
    else await writeJsonAtomic(currentPath(lib, id), next, hooks)
    return next
  })
}

export async function readAssetPalette(asset: AssetHandle): Promise<AssetPaletteSnapshot | null> {
  return readRequestPalette(configurationRoot(asset))
}

async function readRequestPalette(dir: string): Promise<AssetPaletteSnapshot | null> {
  for (const name of ['character-request.json', 'kind-request.json']) {
    const request = await readOptionalJson(join(dir, name))
    if (request === undefined) continue
    const { palette } = asRecord(request, name)
    if (palette === undefined || palette === null) continue
    const raw = asRecord(palette, '에셋 팔레트')
    if (raw.paletteId === undefined && raw.version === undefined) {
      // Legacy profile colors already served as defaults without the library palette's size limit.
      return { colors: asArray(raw.colors, '에셋 팔레트 색').map((color, i) => asString(color, `palette.colors[${i}]`)) }
    }
    return { ...parsePaletteRef(raw), colors: paletteColors(raw.colors) }
  }
  return null
}

export async function assetPaletteState(asset: AssetHandle): Promise<AssetPaletteState | null> {
  const palette = await readAssetPalette(asset)
  if (!palette) return null
  if (palette.paletteId === undefined) return { state: 'profile', palette, currentVersion: null, changed: false }
  const current = await readCurrent(asset.lib, palette.paletteId).catch(() => 'unreadable' as const)
  if (!current || current === 'unreadable') {
    return { state: current ?? 'missing', palette, currentVersion: null, changed: false }
  }
  const changed = hasRemovedColor(palette.colors, new Set(current.colors))
  return { state: changed ? 'changed' : 'same', palette, currentVersion: current.version, changed }
}

function usageFor(uses: Map<string, PaletteUsage>, id: string): PaletteUsage {
  const usage = uses.get(id)
  if (usage) return usage
  const empty: PaletteUsage = { assets: [], profiles: [] }
  uses.set(id, empty)
  return empty
}

async function readPaletteUses(lib: Library): Promise<Map<string, PaletteUsage>> {
  const uses = new Map<string, PaletteUsage>()
  const [profiles, assetIds] = await Promise.all([listProfiles(lib), listAssetIds(lib)])
  for (const { gameId, name, folderName, paletteRef } of profiles) {
    if (!paletteRef) continue
    usageFor(uses, paletteRef.paletteId).profiles.push({
      gameId, ...(name ? { name } : {}), ...(folderName ? { folderName } : {}), version: paletteRef.version
    })
  }
  for (const assetId of assetIds) {
    const asset = await openAsset(lib, assetId).catch(() => null)
    const record = asset?.meta.variantOf ? await readColorVariant(asset).catch(() => null) : null
    if (record?.palette && record.colors) {
      const usage = usageFor(uses, record.palette.paletteId)
      usage.variants ??= []
      usage.variants.push({ assetId, name: asset?.meta.name ?? assetId, version: record.palette.version, colors: [...new Set(Object.values(record.colors))] })
    }
    const folders = asset ? configurationNumbers(asset.meta).map(number => configurationRoot(asset, number)) : [libraryPaths.asset(lib.root, assetId)]
    const used = new Set<string>()
    for (const folder of folders) {
      const palette = await readRequestPalette(folder)
      if (palette?.paletteId === undefined || used.has(palette.paletteId)) continue
      used.add(palette.paletteId)
      usageFor(uses, palette.paletteId).assets.push({ assetId, name: asset?.meta.name ?? assetId, version: palette.version, colors: palette.colors, ...(asset?.meta.profile ? { gameId: asset.meta.profile.gameId } : {}) })
    }
  }
  return uses
}

export async function listPalettes(lib: Library): Promise<{ palettes: PaletteListItem[]; unreadable: string[] }> {
  const entries = await readdir(paletteDir(lib), { withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  })
  const ids = entries.filter((entry) => entry.isFile() && entry.name.endsWith('.json') && !entry.name.startsWith('.'))
    .map((entry) => entry.name.slice(0, -'.json'.length))
  const reads = await Promise.allSettled(ids.map((id) => readCurrent(lib, id)))
  const readable: LibraryPalette[] = []
  const unreadable: string[] = []
  for (const [i, result] of reads.entries()) {
    if (result.status === 'rejected') unreadable.push(ids[i])
    else if (result.value) readable.push(result.value)
  }
  if (!readable.length) return { palettes: [], unreadable: unreadable.sort() }
  const uses = await readPaletteUses(lib)
  const palettes = readable.map((palette) => {
    const { assets, profiles, variants } = usageFor(uses, palette.paletteId)
    const gamesUsing: Record<string, number> = {}
    for (const { gameId } of assets) if (gameId) gamesUsing[gameId] = (gamesUsing[gameId] ?? 0) + 1
    return { ...palette, assetCount: assets.length, ...(variants && { variantCount: variants.length }), profiles, gamesUsing }
  }).sort((a, b) => a.name.localeCompare(b.name, 'ko'))
  return { palettes, unreadable: unreadable.sort() }
}

/** Use the export picture when it exists, then look back along the asset's stages. */
export async function readPalettePicture(asset: AssetHandle, includeDraft = false): Promise<PixelDocument | null> {
  if (asset.meta.method !== 'pixel') return null
  const graph = await stageGraph(asset)
  const exportStage = graph.exportStage ?? await bundleStage(asset)
  const stores = palettePictureStageIds(graph.stages, exportStage).map((id) => new StageStore<PixelDocument>(asset, id))
  for (const store of stores) {
    const version = await store.latestVersion()
    if (version) return version.document
  }
  if (!includeDraft) return null
  for (const store of stores) {
    if (await store.hasDraft()) return (await store.readDraft()).document
  }
  return null
}

async function addOpaquePictureColors(
  asset: AssetHandle, doc: PixelDocument, colors: Set<string>,
  frameIds = doc.frames.map(({ id }) => id), kinds = PREVIEW_KINDS
): Promise<void> {
  for (const frameId of frameIds) {
    const image = await renderFrame(doc, { blobs: asset.blobs }, frameId, kinds, true)
    for (let y = 0; y < image.height; y++) {
      for (let x = 0; x < image.width; x++) {
        const color = pixelAt(image, x, y)
        if (color?.length === 7) colors.add(color)
      }
    }
  }
}

/** Keep the palette order, then any visible colors outside the document palette. */
export async function usedPictureColors(asset: AssetHandle, doc: PixelDocument): Promise<string[]> {
  const seen = new Set<string>()
  await addOpaquePictureColors(asset, doc, seen)
  const ordered = doc.palette.map((color) => color.toLowerCase()).filter((color) => seen.delete(color))
  return [...ordered, ...seen]
}

export async function paletteUsage(lib: Library, id: string): Promise<PaletteColorUsage> {
  await readPalette(lib, id)
  const usage = usageFor(await readPaletteUses(lib), id)
  const colorAssetCounts: Record<string, number> = {}
  for (const { assetId } of usage.assets) {
    const asset = await openAsset(lib, assetId).catch(() => null)
    if (!asset) continue
    if (asset.meta.method !== 'pixel') {
      const method = listMethods().find((entry) => entry.id === asset.meta.method)
      if (!method?.usedPaletteColors) continue
      const stage = new StageStore(asset, method.exportStage)
      const doc = (await stage.latestVersion()) ?? (await stage.hasDraft() ? await stage.readDraft() : null)
      if (!doc) continue
      const colors = await method.usedPaletteColors(doc.document, { blobs: asset.blobs, stage: { asset, id: stage.stageId } })
      for (const color of new Set(colors)) colorAssetCounts[color] = (colorAssetCounts[color] ?? 0) + 1
      continue
    }
    const colors = new Set<string>()
    const doc = await readPalettePicture(asset, true)
    if (doc) await addOpaquePictureColors(asset, doc, colors)
    if (asset.meta.kind === 'character') {
      const version = await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion()
      const directions = version?.document.directions
      if (version && directions) {
        const drawn = [...new Set(Object.values(directions.drawn))]
        await addOpaquePictureColors(asset, version.document, colors, drawn, BODY_KINDS)
      }
    }
    for (const color of colors) colorAssetCounts[color] = (colorAssetCounts[color] ?? 0) + 1
  }
  // A replacement may be absent when every pixel kept its original color.
  for (const variant of usage.variants ?? []) {
    // One variant that cannot be drawn must not hide the use of the others: its recorded colors stay.
    const art = await openAsset(lib, variant.assetId).then(renderVariantArt).catch(() => null)
    if (art) variant.colors = variant.colors.filter(color => art.colors.has(color))
  }
  return { ...usage, colorAssetCounts }
}

export async function removePalette(lib: Library, id: string): Promise<PaletteDeleteResult> {
  return withPaletteLock(lib, async () => {
    await readPalette(lib, id)
    const usage = usageFor(await readPaletteUses(lib), id)
    if (usage.assets.length || usage.profiles.length) return { deleted: false, ...usage }
    // Unpublish first so the current file never points at an archive being deleted.
    await rm(currentPath(lib, id))
    await rm(archiveDir(lib, id), { recursive: true, force: true })
    return { deleted: true }
  })
}

export async function writePaletteGpl(path: string, palette: LibraryPalette): Promise<void> {
  const name = palette.name.replace(/[\r\n]+/g, ' ')
  const lines = palette.colors.map((color) => `${parseHex(color).join(' ')}\t${color}`)
  await writeFileAtomic(path, ['GIMP Palette', `Name: ${name}`, 'Columns: 0', '#', ...lines, ''].join('\n'))
}
