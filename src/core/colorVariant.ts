import { cp, mkdir, readdir, readFile } from 'node:fs/promises'
import { basename, join, relative } from 'node:path'
import { isVariantColor, rgbaColor, type ColorVariantAction, type ColorVariantView } from '../shared/colorVariant'
import { isPortrait } from '../shared/initialPose'
import { KIND_BUNDLE_FILES, WEAPON_POSES } from '../shared/kinds'
import { asRecord } from '../shared/json'
import { configurationRoot, createAsset, openAsset, rigConfigurationFields, rigConfigurationNumber, type AssetHandle } from './asset'
import { colorVariantPath, readColorVariant, recolorBundle, type ColorVariantRecord } from './colorVariantFiles'
import { renderPixelExport, selectExportPreview } from './exportBundle'
import { exists, writeJsonAtomic } from './fsx'
import { hashJson, sha256 } from './hash'
import { kindExporter } from './kinds/export'
import { openLibrary, readProfile } from './library'
import { readAssetPalette } from './palette'
import type { PixelDocument } from './methods/pixel/document'
import { decodePng } from './png'
import { StageStore } from './stage'
import { exportStageOf } from './stages/kinds'
import { pngUrl } from './stages/pictures'
import { withTaskGraphLock } from './stages/taskCommit'

export const supportsColorVariant = ({ meta }: AssetHandle) => meta.method === 'pixel' && !meta.migration && !isPortrait(meta.composition)
  && (meta.kind === 'character' || meta.kind === 'item' || meta.kind === 'prop')

async function stageVersions(asset: AssetHandle): Promise<Record<string, number>> {
  const dir = join(configurationRoot(asset), 'stages')
  if (!await exists(dir)) return {}
  const entries = await readdir(dir, { withFileTypes: true })
  const versions = await Promise.all(entries.filter(entry => entry.isDirectory() && !entry.name.startsWith('.')).map(async ({ name }) =>
    [name, (await new StageStore(asset, name).listVersions()).at(-1)] as const))
  return Object.fromEntries(versions.flatMap(([id, version]) => version === undefined ? [] : [[id, version] as const]))
}

export async function colorVariantOutdated(asset: AssetHandle, record: ColorVariantRecord): Promise<boolean> {
  if (!asset.meta.variantOf) return false
  const source = await openAsset(asset.lib, asset.meta.variantOf.assetId).catch(() => null)
  if (!source) return false
  const versions = await stageVersions(source)
  return Object.entries(versions).some(([id, number]) => number > (record.sourceVersions[id] ?? 0))
    || (await exportStageOf(source)) !== (await exportStageOf(asset))
    || rigConfigurationNumber(source.meta) !== rigConfigurationNumber(asset.meta)
}

async function readVariantSource(asset: AssetHandle, prior: ColorVariantRecord | null) {
  if (!supportsColorVariant(asset)) throw new Error('캐릭터·아이템·소품의 확정한 그림에서 색 변형을 만들 수 있습니다.')
  const stage = new StageStore<PixelDocument>(asset, await exportStageOf(asset))
  const version = await stage.latestVersion()
  if (!version) throw new Error('그림을 확정한 뒤 색 변형을 만들 수 있습니다.')
  const profile = asset.meta.profile ? await readProfile(asset.lib, asset.meta.profile.gameId).catch(() => null) : null
  const kind = kindExporter(asset, { exportGameId: profile?.gameId })
  const selection = kind ? null : await selectExportPreview(asset, version)
  const out = kind ? await recolorBundle(asset, await kind(asset, version))
    : await renderPixelExport(asset, selection!, { blobs: asset.blobs })
  const motions = (out.assetJson.motions ?? {}) as Record<string, { frameWidth: number; frameCount: number; durations?: number[]; loop?: boolean }>
  const colors = new Set<string>()
  const sheets = out.files.filter(({ path }) => path.endsWith('.png')).map(({ path, bytes }) => {
    const picture = decodePng(bytes)
    for (let i = 0; i < picture.data.length; i += 4) if (picture.data[i + 3]) colors.add(rgbaColor(picture.data, i))
    const name = path.replace(/\.png$/, '')
    const staged = selection?.motions.find(({ settings, latest, exclusion }) => settings.request.name === name && latest && !exclusion)
    const doc = staged?.latest?.document
    const motion = doc ? {
      frameWidth: doc.width, frameCount: doc.frames.length, durations: doc.frames.map(frame => frame.durationMs), loop: staged.settings.request.loop
    } : Object.hasOwn(motions, name) ? motions[name] : undefined
    const poses = path === KIND_BUNDLE_FILES.item.poses ? WEAPON_POSES.length : 1
    return {
      path, name: ({ '기준그림': '기준 그림', prop: '소품 그림', item: '아이템 그림', 'item.poses': '드는 자세' } as Record<string, string>)[name] ?? name,
      png: pngUrl(bytes), width: motion?.frameWidth ?? picture.width / poses, height: picture.height,
      durations: motion?.durations ?? Array<number>(motion?.frameCount ?? poses).fill(100),
      loop: motion?.loop ?? true
    }
  })
  const palette = [...new Set((profile?.palette ?? (await readAssetPalette(asset))?.colors ??
    (out.assetJson.palette as { colors?: string[] } | undefined)?.colors ?? [...colors]).map(color => color.toLowerCase()).filter(isVariantColor))]
  const sourceVersions = await stageVersions(asset)
  const snapshot = hashJson({ sourceVersions, profile: profile?.version, palette,
    sizes: sheets.map(({ path, durations, width, height }) => ({ path, durations, width, height })),
    art: out.files.map(({ path, bytes }) => [path, sha256(bytes)]) })
  const view: ColorVariantView = {
    name: asset.meta.name, snapshot, palette, colors: [...colors], sheets,
    ...(prior && { edits: { colors: prior.colors, kept: prior.sourceSnapshot === snapshot ? prior.kept : {} } })
  }
  return { version, view, sourceVersions }
}

const CONFIG_FILES = ['character-request.json', 'kind-request.json', 'motion-look.json', 'asset-inputs.json', 'palette.json']
const STAGE_FILES = new Set(['versions', 'motion.json', 'plans', 'pose-overrides.json', 'pose-notes'])

/** Copy confirmed documents and their inputs. The new asset has its own working history and publication records. */
async function copyConfirmed(source: AssetHandle, variant: AssetHandle) {
  const from = configurationRoot(source)
  const to = configurationRoot(variant)
  const adapt = async (file: string) => {
    const root = asRecord(JSON.parse(await readFile(file, 'utf8')), file)
    const update = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(update)
      if (value === null || typeof value !== 'object') return value
      return Object.fromEntries(Object.entries(value).map(([key, cell]) => [key, key === 'assetId' && cell === source.meta.assetId ? variant.meta.assetId : update(cell)]))
    }
    // Confirmed documents retain their hash. Only graph references outside the document change.
    const { document, ...other } = root
    await writeJsonAtomic(file, { ...asRecord(update(other), file), ...(document === undefined ? {} : { document }) })
  }
  await cp(source.blobs.dir, variant.blobs.dir, { recursive: true, filter: path => path === source.blobs.dir || /^[a-f0-9]{64}\.[a-z0-9]{1,10}$/.test(basename(path)) })
  await mkdir(to, { recursive: true })
  for (const file of CONFIG_FILES) {
    if (!await exists(join(from, file))) continue
    await cp(join(from, file), join(to, file))
    await adapt(join(to, file))
  }
  const stages = join(from, 'stages')
  const destination = join(to, 'stages')
  await cp(stages, destination, { recursive: true, filter: path => {
    const parts = relative(stages, path).split('/')
    return parts.length < 2 || STAGE_FILES.has(parts[1])
  } })
  for (const entry of await readdir(destination, { recursive: true })) {
    if (entry.endsWith('.json')) await adapt(join(destination, entry))
  }
}

export async function colorVariant(root: string, assetId: string, action: ColorVariantAction) {
  const lib = await openLibrary(root)
  const picked = await openAsset(lib, assetId)
  const prior = await readColorVariant(picked)
  const sourceId = prior && picked.meta.variantOf ? picked.meta.variantOf.assetId : assetId
  return withTaskGraphLock(await openAsset(lib, sourceId), async () => {
    const source = await openAsset(lib, sourceId)
    const { version, view, sourceVersions } = await readVariantSource(source, prior)
    if (action.kind === 'open') return { view }
    if (view.snapshot !== action.snapshot) throw new Error('그사이 확정 그림이나 팔레트가 바뀌었습니다. 색 변형을 다시 열어 주세요.')
    const name = action.name.trim()
    if (!name || name.length > 100) throw new Error('새 에셋 이름을 1~100자로 적어 주세요.')
    const colors = Object.fromEntries(Object.entries(action.colors).filter(([from, to]) => from !== to))
    if (!Object.keys(colors).length) throw new Error('바꿀 색을 골라 주세요.')
    if (Object.entries(colors).some(([from, to]) => !view.colors.includes(from) || !view.palette.includes(to))) throw new Error('그림의 색과 팔레트에서 바꿀 색을 골라 주세요.')
    const kept = Object.fromEntries(Object.entries(action.kept).map(([path, cells]) => {
      const sheet = view.sheets.find(item => item.path === path)
      if (!sheet || cells.some(cell => !Number.isInteger(cell) || cell < 0 || cell >= sheet.width * sheet.height * sheet.durations.length)) {
        throw new Error('원래 색을 남길 칸을 다시 골라 주세요.')
      }
      return [path, [...new Set(cells)].sort((a, b) => a - b)]
    }))
    const record: ColorVariantRecord = { schemaVersion: 1, sourceName: source.meta.name, sourceSnapshot: view.snapshot, sourceVersions, colors, kept }
    const variant = await createAsset(lib, {
      kind: source.meta.kind, method: source.meta.method, name, profile: source.meta.profile, viewpoint: source.meta.viewpoint,
      variantOf: { assetId: sourceId, version: version.version }
    }, async asset => {
      Object.assign(asset.meta, rigConfigurationFields(source.meta), {
        goal: source.meta.goal, finish: source.meta.finish, outline: source.meta.outline,
        ...(rigConfigurationNumber(source.meta) !== 1 && { rigConfigurations: { active: rigConfigurationNumber(source.meta), revision: 0, saved: {} } })
      })
      await writeJsonAtomic(join(asset.dir, 'meta.json'), asset.meta)
      await copyConfirmed(source, asset)
      await writeJsonAtomic(colorVariantPath(asset), record)
    })
    return { assetId: variant.meta.assetId, stageId: version.stageId }
  })
}
