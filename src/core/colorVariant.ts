import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import { basename, dirname, join, relative } from 'node:path'
import { applyVariantColors, isVariantColor, rgbaColor, type ColorVariantAction, type ColorVariantView } from '../shared/colorVariant'
import { isPortrait } from '../shared/initialPose'
import { ITEM_FINISH_STAGE, KIND_BUNDLE_FILES, PROP_FINISH_STAGE, PROP_STATES_STAGE, WEAPON_POSES } from '../shared/kinds'
import { asRecord } from '../shared/json'
import { TRAIL_PARTS, TRAIL_STAGE, trailFile, trailPartName } from '../shared/trail'
import { configurationRoot, createAsset, openAsset, rigConfigurationFields, rigConfigurationNumber, withRigConfiguration, type AssetHandle } from './asset'
import { colorVariantPath, readColorVariant, type ColorVariantRecord } from './colorVariantFiles'
import { palettePictureSources, renderPixelExport, selectExportPreview } from './exportBundle'
import { exists, writeJsonAtomic } from './fsx'
import { hashJson, sha256 } from './hash'
import { kindExporter } from './kinds/export'
import { openLibrary, readProfile } from './library'
import { readAssetPalette, readPalette } from './palette'
import type { PixelDocument } from './methods/pixel/document'
import { decodePng } from './png'
import { documentHash, StageStore, type VersionFile } from './stage'
import { exportStageOf } from './stages/kinds'
import { pngUrl } from './stages/pictures'
import { withMetaLock, withStageLock, withStageLocks } from './stageLock'
import { withTaskGraphLock } from './stages/taskCommit'
import { recolorVariantDocument, type KeptFrames } from './colorVariantArt'
import { copyTrail } from './colorVariantTrail'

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
  return record.schemaVersion === 1 || Object.entries(versions).some(([id, number]) => number > (record.sourceVersions[id] ?? 0))
    || (await exportStageOf(source)) !== record.sourceStage
    || rigConfigurationNumber(source.meta) !== (record.sourceConfiguration ?? rigConfigurationNumber(asset.meta))
}

async function readVariantSource(asset: AssetHandle, prior: ColorVariantRecord | null) {
  if (!supportsColorVariant(asset)) throw new Error('캐릭터·아이템·소품의 확정한 그림에서 색 변형을 만들 수 있습니다.')
  const stage = new StageStore<PixelDocument>(asset, await exportStageOf(asset))
  const version = await stage.latestVersion()
  if (!version) throw new Error('그림을 확정한 뒤 색 변형을 만들 수 있습니다.')
  const profile = asset.meta.profile ? await readProfile(asset.lib, asset.meta.profile.gameId).catch(() => null) : null
  const kind = kindExporter(asset, { exportGameId: profile?.gameId })
  const selection = kind ? null : await selectExportPreview(asset, version)
  const out = kind ? await kind(asset, version)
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
    const trail = selection?.trail
    const part = trail && TRAIL_PARTS.find(id => trailFile(id) === path)
    return {
      path, name: part ? trailPartName(trail!.document.kind, part) : ({ '기준그림': '기준 그림', prop: '소품 그림', item: '아이템 그림', 'item.poses': '드는 자세' } as Record<string, string>)[name] ?? name,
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
  return { version, view, sourceVersions, selection, files: out.files }
}

const CONFIG_FILES = ['character-request.json', 'kind-request.json', 'motion-look.json', 'asset-inputs.json', 'palette.json']
const STAGE_FILES = new Set(['motion.json', 'plans', 'pose-overrides.json', 'pose-notes'])
type VariantSource = Awaited<ReturnType<typeof readVariantSource>>
type Confirmed = VersionFile<PixelDocument>
type VersionMap = Map<string, Map<number, Confirmed>>

/** Bind sheet cells to the actual confirmed document and cut that supplied them. */
async function keptFrames(source: AssetHandle, input: VariantSource, kept: ColorVariantRecord['kept']) {
  const { version, view, selection } = input
  const pictures = selection && palettePictureSources(selection)
  const result = new Map<string, KeptFrames>()
  for (const [path, cells] of Object.entries(kept)) {
    // The parts of a snake or a leg have no stage picture: copyTrail keeps their cells.
    if (!cells.length || (selection?.trail && TRAIL_PARTS.some(id => trailFile(id) === path))) continue
    const sheet = view.sheets.find(item => item.path === path)!
    const picked = pictures?.get(path)
    let stage = picked?.stageId ?? version.stageId
    let number = picked?.version ?? version.version
    let frames = picked?.frameIds
    if (!pictures) {
      if (path === KIND_BUNDLE_FILES.item.picture || path === KIND_BUNDLE_FILES.prop.picture) {
        stage = source.meta.kind === 'item' ? ITEM_FINISH_STAGE : PROP_FINISH_STAGE
        const finish = stage === version.stageId ? version : await new StageStore<PixelDocument>(source, stage).latestVersion()
        number = finish?.version ?? number
        if (!finish?.document.layered) frames = finish?.document.frames.slice(0, 1).map(({ id }) => id)
      } else if (path === KIND_BUNDLE_FILES.item.poses && version.document.finish?.kind === 'poses') {
        const { poses } = version.document.finish
        frames = WEAPON_POSES.map(pose => poses[pose].frameId)
      } else if (version.stageId === PROP_STATES_STAGE && version.document.finish?.kind === 'states') {
        const state = Object.entries(version.document.finish.states).find(([name]) => path === `states/${name}.png`)
        if (state?.[1]) frames = [state[1]]
      }
    }
    if (!frames?.length) throw new Error(`${sheet.name}의 남긴 칸을 작업 그림에 정확히 옮길 수 없습니다. 이 그림의 남긴 칸을 풀고 저장해 주세요.`)
    const cuts = result.get(`${stage}/${number}`) ?? new Map<string, Set<number>>()
    result.set(`${stage}/${number}`, cuts)
    const width = sheet.width * frames.length
    for (const cell of cells) {
      const x = cell % width, y = Math.floor(cell / width)
      const frameId = frames[Math.floor(x / sheet.width)]
      const saved = cuts.get(frameId) ?? new Set<number>()
      saved.add(y * sheet.width + x % sheet.width)
      cuts.set(frameId, saved)
    }
  }
  return result
}

function remapReferences(value: unknown, source: AssetHandle, variant: AssetHandle, versions: VersionMap): unknown {
  if (Array.isArray(value)) return value.map(entry => remapReferences(entry, source, variant, versions))
  if (value === null || typeof value !== 'object') return value
  const record = asRecord(value, '색 변형 입력')
  const mapped = Object.fromEntries(Object.entries(record).map(([key, entry]) => [key, remapReferences(entry, source, variant, versions)]))
  if (record.assetId !== source.meta.assetId) return mapped
  const replacement = typeof record.stageId === 'string' && typeof record.version === 'number' && versions.get(record.stageId)?.get(record.version)
  return { ...mapped, assetId: variant.meta.assetId, ...(replacement && { version: replacement.version, hash: replacement.documentHash }) }
}

async function copyConfirmed(source: AssetHandle, variant: AssetHandle, input: VariantSource, record: ColorVariantRecord, current?: AssetHandle) {
  const from = configurationRoot(source)
  const to = configurationRoot(variant)
  const stages = join(from, 'stages')
  const destination = join(to, 'stages')
  const kept = await keptFrames(source, input, record.kept)
  await cp(source.blobs.dir, variant.blobs.dir, { recursive: true, force: false, filter: path =>
    path === source.blobs.dir || /^[a-f0-9]{64}\.[a-z0-9]{1,10}$/.test(basename(path)) })
  await mkdir(to, { recursive: true })
  await cp(stages, destination, { recursive: true, filter: path => {
    const parts = relative(stages, path).split('/')
    return parts.length < 2 || STAGE_FILES.has(parts[1])
  } })

  const versions: VersionMap = new Map()
  for (const stageId of Object.keys(input.sourceVersions)) {
    if (stageId === TRAIL_STAGE) continue
    const src = new StageStore<PixelDocument>(source, stageId)
    const offset = current ? (await new StageStore(current, stageId).listVersions()).at(-1) ?? 0 : 0
    const rows = new Map<number, Confirmed>()
    for (const number of await src.listVersions()) {
      const confirmed = await src.readVersion(number)
      const document = await recolorVariantDocument(variant, confirmed.document, record,
        kept.get(`${stageId}/${number}`) ?? new Map(), input.view.palette)
      rows.set(number, { ...confirmed, version: offset + number, document, documentHash: documentHash(document) })
    }
    versions.set(stageId, rows)
  }
  for (const entry of await readdir(destination, { recursive: true })) {
    if (!entry.endsWith('.json')) continue
    const path = join(destination, entry)
    await writeJsonAtomic(path, remapReferences(JSON.parse(await readFile(path, 'utf8')), source, variant, versions))
  }
  for (const file of CONFIG_FILES) {
    if (!await exists(join(from, file))) continue
    const value = JSON.parse(await readFile(join(from, file), 'utf8'))
    await writeJsonAtomic(join(to, file), remapReferences(value, source, variant, versions))
  }
  const recoloredAt = new Date().toISOString()
  for (const [id, rows] of versions) for (const [number, confirmed] of rows) {
    const { document, ...fields } = confirmed
    await writeJsonAtomic(join(destination, id, 'versions', `v${confirmed.version}.json`), {
      ...asRecord(remapReferences(fields, source, variant, versions), '색 변형 확정판'), document,
      variantSource: { configuration: rigConfigurationNumber(source.meta), version: number, recoloredAt }
    })
  }
  await copyTrail(source, variant, record, { current, recoloredAt, versionOf: (stageId, version) => versions.get(stageId)?.get(version)?.version })

  // Compare the normal output with the preview before making the new documents visible.
  const rebuilt = (await readVariantSource(variant, null)).files
  for (const { path, bytes } of input.files) {
    if (!path.endsWith('.png')) continue
    const file = rebuilt.find(item => item.path === path)
    const expected = decodePng(bytes)
    applyVariantColors(expected.data, record.colors, new Set(record.kept[path]))
    const actual = file && decodePng(file.bytes)
    if (!actual || actual.width !== expected.width || actual.height !== expected.height ||
      !Buffer.from(expected.data).equals(Buffer.from(actual.data))) {
      throw new Error(`${path}의 미리 보기와 저장할 그림이 다릅니다. 겹쳐 합성하거나 마무리에서 생긴 색은 작업 그림의 한 칸으로 옮길 수 없습니다.`)
    }
  }
}
async function remakeVariant(source: AssetHandle, picked: AssetHandle, input: VariantSource, record: ColorVariantRecord) {
  await withStageLock(join(picked.dir, '.export-lock'), async () => {
    const current = await openAsset(picked.lib, picked.meta.assetId)
    await withTaskGraphLock(current, () => withStageLocks(configurationRoot(current), () => withMetaLock(current.dir, async () => {
      const latest = await openAsset(current.lib, current.meta.assetId)
      const prior = await readColorVariant(latest)
      if (!prior || !await colorVariantOutdated(latest, prior)) throw new Error('이미 원본의 새 판으로 다시 만들었습니다.')
      const temp = await mkdtemp(join(latest.dir, '.color-variant-'))
      const meta = {
        ...withRigConfiguration(latest.meta, rigConfigurationFields(source.meta)),
        motions: { ...source.meta.motions, ...latest.meta.motions },
        variantOf: { assetId: source.meta.assetId, version: input.version.version },
        goal: source.meta.goal, finish: source.meta.finish, outline: source.meta.outline
      }
      const staged = { ...latest, dir: temp, meta, blobs: latest.blobs }
      try {
        await copyConfirmed(source, staged, input, record, latest)
        const files = (await readdir(temp, { recursive: true, withFileTypes: true }))
          .filter(entry => entry.isFile())
          .map(entry => relative(temp, join(entry.parentPath, entry.name)))
        await writeJsonAtomic(join(temp, 'meta.json'), meta)
        await writeJsonAtomic(colorVariantPath(staged), record)
        files.push('meta.json', relative(temp, colorVariantPath(staged)))
        const liveRoot = configurationRoot(latest)
        const replaced = new Set(files)
        const clean = CONFIG_FILES.map(file => relative(latest.dir, join(liveRoot, file)))
        const discontinued = new Set<string>()
        const stages = join(liveRoot, 'stages')
        for (const { name, isDir } of (await readdir(stages, { withFileTypes: true })).map(entry => ({ name: entry.name, isDir: entry.isDirectory() }))) {
          // copyTrail adds to the variant's snake and replaces only its work; without one in the source it stays.
          if (!isDir || name === TRAIL_STAGE) continue
          const stage = new StageStore(latest, name)
          if (await stage.hasDraft()) {
            const draft = await stage.readDraft()
            if (draft.origin?.pending) throw new Error('실행 결과를 받아들이거나 버린 뒤 색 변형을 다시 만들어 주세요.')
          }
          const stageFiles = ['draft.json', ...STAGE_FILES]
          if (!Object.hasOwn(input.sourceVersions, name)) {
            stageFiles.push('versions')
            discontinued.add(relative(latest.dir, join(stages, name, 'versions')))
          }
          clean.push(...stageFiles.map(file => relative(latest.dir, join(stages, name, file))))
        }
        const backup = await mkdtemp(join(latest.dir, '.variant-previous-'))
        const parked = new Map<string, string>()
        const installed: string[] = []
        const park = async (file: string, dest: string) => {
          const live = join(latest.dir, file)
          if (!await exists(live)) return
          await mkdir(dirname(join(dest, file)), { recursive: true })
          await rename(live, join(dest, file))
          parked.set(live, join(dest, file))
        }
        const archive = join(latest.dir, 'variant-history', basename(backup))
        try {
          for (const file of clean) {
            // A stage plan directory may also contain files from the new source.
            if (!replaced.has(file)) await park(file, discontinued.has(file) ? archive : backup)
          }
          for (const file of files) {
            const dest = join(latest.dir, file)
            await park(file, backup)
            await mkdir(dirname(dest), { recursive: true })
            await rename(join(temp, file), dest)
            installed.push(dest)
          }
        } catch (error) {
          for (const file of installed.reverse()) await rm(file, { force: true })
          for (const [live, old] of [...parked].reverse()) {
            await rm(live, { recursive: true, force: true })
            await rename(old, live)
          }
          throw error
        }
        await rm(backup, { recursive: true, force: true })
      } finally {
        await rm(temp, { recursive: true, force: true })
      }
    })))
  })
}

export async function colorVariant(root: string, assetId: string, action: ColorVariantAction) {
  const lib = await openLibrary(root)
  const picked = await openAsset(lib, assetId)
  const prior = await readColorVariant(picked)
  const sourceId = prior && picked.meta.variantOf ? picked.meta.variantOf.assetId : assetId
  return withTaskGraphLock(await openAsset(lib, sourceId), async () => {
    const source = await openAsset(lib, sourceId)
    const input = await readVariantSource(source, prior)
    const { version, view, sourceVersions } = input
    if (action.kind === 'open') {
      if (!source.meta.profile) {
        view.canPickPalette = true
        view.savedPalette = prior?.palette
      }
      if (prior && await colorVariantOutdated(picked, prior)) view.remakeName = picked.meta.name
      else if (prior) view.startName = picked.meta.name
      return { view }
    }
    if (view.snapshot !== action.snapshot) throw new Error('그사이 확정 그림이나 팔레트가 바뀌었습니다. 색 변형을 다시 열어 주세요.')
    if (action.asNew && (!prior || await colorVariantOutdated(picked, prior))) throw new Error('원본이 바뀌었습니다. 색 변형을 다시 열어 주세요.')
    const remake = prior && !action.asNew
    const name = remake ? picked.meta.name : action.name.trim()
    if (!name || name.length > 100) throw new Error('새 에셋 이름을 1~100자로 적어 주세요.')
    const colors = Object.fromEntries(Object.entries(action.colors).filter(([from, to]) => from !== to))
    if (!Object.keys(colors).length) throw new Error('바꿀 색을 골라 주세요.')
    let palette: ColorVariantRecord['palette']
    if (action.palette) {
      if (source.meta.profile) throw new Error('게임 프로필의 팔레트에서 골라 주세요.')
      const { paletteId, version } = action.palette
      const saved = prior?.palette
      const selected = saved && saved.paletteId === paletteId && saved.version === version
        ? saved : await readPalette(lib, paletteId, version)
      palette = { paletteId: selected.paletteId, version: selected.version, name: selected.name, colors: selected.colors }
    }
    const allowed = palette?.colors ?? view.palette
    if (Object.entries(colors).some(([from, to]) => !view.colors.includes(from) || !allowed.includes(to))) throw new Error('그림의 색과 팔레트에서 바꿀 색을 골라 주세요.')
    const kept = Object.fromEntries(Object.entries(action.kept).map(([path, cells]) => {
      const sheet = view.sheets.find(item => item.path === path)
      if (!sheet || cells.some(cell => !Number.isInteger(cell) || cell < 0 || cell >= sheet.width * sheet.height * sheet.durations.length)) {
        throw new Error('원래 색을 남길 칸을 다시 골라 주세요.')
      }
      return [path, [...new Set(cells)].sort((a, b) => a - b)]
    }))
    const record: ColorVariantRecord = { schemaVersion: 2, sourceConfiguration: rigConfigurationNumber(source.meta), sourceStage: version.stageId, sourceName: source.meta.name, sourceSnapshot: view.snapshot, sourceVersions, colors, kept, ...(palette && { palette }) }
    if (remake) {
      await remakeVariant(source, picked, input, record)
      return { assetId, stageId: version.stageId }
    }
    const variant = await createAsset(lib, {
      kind: source.meta.kind, method: source.meta.method, name, profile: source.meta.profile, viewpoint: source.meta.viewpoint,
      variantOf: { assetId: sourceId, version: version.version }
    }, async asset => {
      Object.assign(asset.meta, rigConfigurationFields(source.meta), {
        goal: source.meta.goal, finish: source.meta.finish, outline: source.meta.outline,
        ...(rigConfigurationNumber(source.meta) !== 1 && { rigConfigurations: { active: rigConfigurationNumber(source.meta), revision: 0, saved: {} } })
      })
      await writeJsonAtomic(join(asset.dir, 'meta.json'), asset.meta)
      await copyConfirmed(source, asset, input, record)
      await writeJsonAtomic(colorVariantPath(asset), record)
    })
    return { assetId: variant.meta.assetId, stageId: version.stageId }
  })
}
