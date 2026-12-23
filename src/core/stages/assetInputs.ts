import { BOX_WALL_MATERIAL_SLOT, DOOR_WALL_SLOT, MATERIAL_FINISH_STAGE, TILESET_FINISH_STAGE, isBoxWall, wallSettingsProblem, type BoxWallSettings } from '../../shared/tileKinds'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pickPictureSet, type AssetInputChoice, type AssetInputSlot, type AssetInputView, type AssetInputsFile, type AssetOutput } from '../../shared/assetInputs'
import { PROP_FINISH_STAGE } from '../../shared/kinds'
import { SCENE_METHOD, SCENE_STAGES } from '../../shared/scene'
import { wordJosa } from '../../shared/korean'
import { configurationNumbers, configurationRoot, openAsset, rigConfigurationNumber, withRigConfiguration, type AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { finishedKindPicture } from './pictures'
import { blankImage, decodePng, encodePng, paste } from '../png'
import type { PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import { ASSET_INPUTS_FILE, isAssetInputRef, type AssetInputRef, type ReadAssetOutput } from '../kinds/tileRegistry'
import { TILE_KIND_STAGES } from '../kinds/tileStages'
import { materialPatternChecks } from '../kinds/materialDensity'
import { runTilePython, tilePySpec, type TileRunOptions } from '../kinds/tileRun'
import { openLibrary, type Library } from '../library'
import type { InputVersionRef, TilesetMaterialUpdate } from '../../shared/stages'
import { getMethod } from '../method'
import { StageStore, type InputRef } from '../stage'
import { pictureStageOf, readKindRequest, readTileRequest } from './kinds'

const inputPath = (asset: AssetHandle): string => join(configurationRoot(asset), ASSET_INPUTS_FILE)

export async function readAssetInputs(asset: AssetHandle): Promise<AssetInputChoice[]> {
  if (!(await exists(inputPath(asset)))) return []
  const file = await readJson(inputPath(asset)) as AssetInputsFile
  if (file.schemaVersion !== 1 || !Array.isArray(file.choices)) throw new Error('에셋 입력 기록을 읽을 수 없습니다')
  return file.choices
}

export async function assetInputSlots(asset: AssetHandle): Promise<AssetInputSlot[]> {
  if (asset.meta.method !== 'pixel') return []
  const request = await readTileRequest(asset)
  const slots = request ? TILE_KIND_STAGES[request.settings.kind].assetInputs(request) : []
  return [...slots, { id: 'design', label: '디자인 입력', stageId: '01-design', shape: 'picture-set', kinds: [], required: false }]
}

function validId(id: string): boolean {
  return typeof id === 'string' && /^[\w-]+$/.test(id)
}

export async function assetOutput(source: AssetHandle, stageId: string, document: unknown): Promise<AssetOutput> {
  const method = getMethod(source.meta.method)
  if (source.meta.method === 'pixel' && source.meta.kind === 'prop' && stageId === PROP_FINISH_STAGE) {
    const doc = document as PixelDocument
    const request = await readKindRequest(source)
    const image = await finishedKindPicture(source, doc)
    const blob = await source.blobs.put(encodePng(image), 'png')
    return { shape: 'picture-set', set: {
      schemaVersion: 1, view: request?.settings.kind === 'prop' ? request.settings.prop.view : null,
      canvas: { width: image.width, height: image.height }, baseDirection: 'single',
      anchor: doc.finish?.kind === 'prop' ? doc.finish.anchor : null, loop: false,
      directions: [{ id: 'single', frames: [{ blob: { hash: blob.hash, ext: 'png' }, durationMs: 100, takenAtMs: null }] }]
    } }
  }
  if (!method.output) throw new Error('이 방식은 다른 에셋에 입력을 넘기지 않습니다')
  return method.output(document, { blobs: source.blobs, stage: { asset: source, id: stageId } })
}

export async function readAssetInputVersion(lib: Library, ref: InputVersionRef) {
  if (!validId(ref.assetId) || !validId(ref.stageId) || !Number.isSafeInteger(ref.version) || ref.version < 1) {
    throw new Error('에셋 입력 판 번호나 경로가 올바르지 않습니다')
  }
  const source = await openAsset(lib, ref.assetId)
  const configurations = source.meta.rigConfigurations
  let missingVersion: NodeJS.ErrnoException | undefined
  let hasVersion = false
  for (const number of configurationNumbers(source.meta)) {
    const saved = configurations?.saved[number]
    const scoped = saved && number !== rigConfigurationNumber(source.meta)
      ? { ...source, meta: { ...withRigConfiguration(source.meta, saved), rigConfigurations: { ...configurations!, active: number } } }
      : source
    const version = await new StageStore(scoped, ref.stageId).readVersion(ref.version).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error
      missingVersion ??= error
      return null
    })
    if (!version) continue
    if (version.documentHash === ref.hash) return { source: scoped, version }
    hasVersion = true
  }
  if (!hasVersion && missingVersion) throw missingVersion
  throw new Error('입력 판의 기록과 그림 해시가 다릅니다')
}

export const readAssetOutput: ReadAssetOutput = async (root, ref) => {
  const { source, version } = await readAssetInputVersion(await openLibrary(root), ref)
  return { source, output: await assetOutput(source, ref.stageId, version.document) }
}

/**
 * W95 (w95-box-wall.md 5-3): every variant of a material's confirmed version, side by side in their order. A box wall's
 * 01 shows this picture as its 시안 and 02 composes the wall from the confirmed 시안, so both read the same one.
 */
export async function materialVariantStrip(lib: Library, ref: InputVersionRef): Promise<{ source: AssetHandle; bytes: Buffer; variants: number; tileSize: number }> {
  const { source, doc } = await readFinishedMaterial(lib, ref)
  const strip = blankImage(doc.width * doc.frames.length, doc.height)
  for (const [index, { id }] of doc.frames.entries()) {
    const frame = await renderFrame(doc, { blobs: source.blobs }, id, BODY_KINDS, true)
    paste(strip, frame, index * doc.width, 0)
  }
  return { source, bytes: encodePng(strip), variants: doc.frames.length, tileSize: doc.width }
}

/** Inspect the same confirmed pixels and sampling geometry used by a new box wall. */
export async function wallMaterialPattern(root: string, ref: InputVersionRef,
  geometry: Pick<BoxWallSettings, 'view' | 'tileSize' | 'variants'>, options: TileRunOptions): Promise<boolean> {
  const { view, tileSize, variants } = geometry
  if (view !== 'top-down' && view !== 'quarter') throw new Error('벽 세트의 시점을 다시 골라 주세요.')
  const wall: BoxWallSettings = { view, tileSize, variants, shape: 'box', actor: null, floor: null,
    material: { source: 'asset', assetId: ref.assetId } }
  const problem = wallSettingsProblem(wall)
  if (problem) throw new Error(problem)

  const material = await materialVariantStrip(await openLibrary(root), ref)
  const oversized = boxMaterialSizeProblem(material.tileSize, material.tileSize, tileSize)
  if (oversized) throw new Error(oversized)
  const output = await runTilePython(tmpdir(), {
    mode: 'box-material-pattern', sourceHash: ref.hash, spec: tilePySpec({ kind: 'wall', wall }, []),
    args: { boxMaterialTileSize: material.tileSize }
  }, { 'box-material.png': material.bytes }, options)
  if (output.result.failure) throw new Error(output.result.failure.reason)
  const tiles = (output.result.tiles ?? []).map(({ file }) => decodePng(output.pictures.get(file)!))
  return materialPatternChecks(tiles, wall.tileSize).some(({ ok }) => !ok)
}

export async function readFinishedMaterial(lib: Library, ref: InputVersionRef) {
  const { source, version } = await readAssetInputVersion(lib, ref)
  const doc = version.document as PixelDocument
  if (source.meta.kind !== 'material' || ref.stageId !== MATERIAL_FINISH_STAGE || doc.finish?.kind !== 'material') {
    throw new Error('재질은 마무리를 확정한 재질 에셋에서 골라 주세요')
  }
  return { source, doc }
}

export function boxMaterialSizeProblem(width: number, height: number, size: number): string | null {
  return width > size || height > size
    ? `이 재질은 ${width}칸입니다. ${size}칸에 맞게 새로 그리거나 칸 크기가 맞는 재질을 골라 주세요.`
    : null
}

export async function readPropPalette(lib: Library, ref: InputVersionRef): Promise<string[]> {
  const { source, version } = await readAssetInputVersion(lib, ref)
  const doc = version.document as PixelDocument
  if (source.meta.kind !== 'prop' || source.meta.method !== 'pixel' || ref.stageId !== PROP_FINISH_STAGE || !doc.palette?.length) {
    throw new Error('팔레트는 마무리를 확정한 소품에서 골라 주세요')
  }
  return [...doc.palette]
}

function isMotionDesignSource(source: AssetHandle, ref: Pick<AssetInputRef, 'slot' | 'stageId'>): boolean {
  return source.meta.method === SCENE_METHOD && ref.slot === 'design' && ref.stageId === SCENE_STAGES.motion
}

export async function assetInputOutputChange(asset: AssetHandle, used: InputRef, latest: InputRef) {
  if (used.assetId !== latest.assetId || used.stageId !== latest.stageId) return
  try {
    const source = await openAsset(asset.lib, used.assetId)
    const describe = getMethod(source.meta.method).outputChange
    if (!describe || (used.stageId !== await pictureStageOf(source) && !(isAssetInputRef(used) && isMotionDesignSource(source, used)))) return
    const stage = new StageStore(source, used.stageId)
    const [before, after] = await Promise.all([stage.readVersion(used.version), stage.readVersion(latest.version)])
    if (before.documentHash === used.hash && after.documentHash === latest.hash) return describe(before.document, after.document)
  } catch {
    // A missing old source version still leaves the ordinary upstream change visible.
  }
}

export function choiceRef(choice: AssetInputChoice): AssetInputRef {
  return { ...choice.version, slot: choice.slot, ...(choice.pick ? { pick: choice.pick } : {}) }
}

export async function writeAssetInputs(asset: AssetHandle, choices: AssetInputChoice[]): Promise<void> {
  const slots = await assetInputSlots(asset)
  const request = await readTileRequest(asset)
  const palette = new Set(request?.defaults.palette ?? [])
  const seen = new Set<string>()
  const visit = async (id: string, ancestors: ReadonlySet<string>): Promise<void> => {
    if (ancestors.has(id)) throw new Error('자기 자신으로 돌아오는 에셋 입력은 고를 수 없습니다')
    if (!validId(id)) throw new Error('에셋 입력 ID가 올바르지 않습니다')
    const source = await openAsset(asset.lib, id)
    for (const dependency of await readAssetInputs(source)) await visit(dependency.assetId, new Set([...ancestors, id]))
  }
  const saved: AssetInputChoice[] = []
  for (const choice of choices) {
    const slot = slots.find(({ id }) => id === choice.slot)
    if (!slot || seen.has(slot.id) || choice.version.assetId !== choice.assetId) throw new Error('에셋 입력 자리를 하나씩 골라 주세요')
    seen.add(slot.id)
    await visit(choice.assetId, new Set([asset.meta.assetId]))
    const { source, output } = await readAssetOutput(asset.lib.root, choiceRef(choice))
    if ((choice.version.stageId !== await pictureStageOf(source) && !isMotionDesignSource(source, choiceRef(choice))) || output.shape !== slot.shape ||
        (slot.kinds.length > 0 && !slot.kinds.includes(source.meta.kind))) throw new Error(`${slot.label}에 맞는 확정 판을 골라 주세요`)
    if (source.meta.kind === 'prop' && source.meta.method === 'pixel' && asset.meta.kind !== 'prop') {
      throw new Error('확정한 소품 그림은 새 소품의 시작 그림으로 고를 수 있습니다')
    }
    if (output.shape === 'picture-set') {
      if (!choice.pick) throw new Error('디자인 입력의 방향과 컷을 골라 주세요')
      saved.push({ ...choice, name: source.meta.name, pick: pickPictureSet(output.set, choice.pick) })
      continue
    }
    if (request?.settings.kind === 'wall' && slot.id === BOX_WALL_MATERIAL_SLOT) {
      const { wall } = request.settings
      if (!isBoxWall(wall) || wall.material.source !== 'asset' || wall.material.assetId !== choice.assetId) throw new Error(`${slot.label}의 에셋을 확인해 주세요`)
      const problem = boxMaterialSizeProblem(output.width, output.height, wall.tileSize)
      if (problem) throw new Error(problem)
      saved.push({ slot: choice.slot, assetId: choice.assetId, version: choice.version, name: source.meta.name })
      continue
    }
    if (request?.settings.kind === 'door') {
      // W96: the door set's own wall set and leaf material, as its settings name them.
      const { door } = request.settings
      if (choice.assetId !== (slot.id === DOOR_WALL_SLOT ? door.wall : door.leaf)) throw new Error(`${slot.label}의 에셋을 확인해 주세요`)
      const problem = slot.id === DOOR_WALL_SLOT ? null : boxMaterialSizeProblem(output.width, output.height, door.tileSize)
      if (problem) throw new Error(problem)
      saved.push({ slot: choice.slot, assetId: choice.assetId, version: choice.version, name: source.meta.name })
      continue
    }
    if (request?.settings.kind !== 'tileset' || (slot.id !== 'upper' && slot.id !== 'lower')) throw new Error('재질을 쓸 자리를 골라 주세요')
    const settings = request.settings.tileset
    const side = settings[slot.id]
    if (side.source !== 'asset' || side.assetId !== choice.assetId ||
        output.width !== settings.tileSize || output.height !== settings.tileSize) throw new Error(`${slot.label}의 에셋과 한 칸 크기를 확인해 주세요`)
    for (const color of output.palette) palette.add(color)
    saved.push({ slot: choice.slot, assetId: choice.assetId, version: choice.version, name: source.meta.name })
  }
  if (slots.some((slot) => slot.required && !seen.has(slot.id))) throw new Error(request?.settings.kind === 'wall' ? '재질의 확정 판을 골라 주세요' : request?.settings.kind === 'door' ? '벽 세트와 문짝 재질의 확정 판을 골라 주세요' : '위아래 재질의 확정 판을 골라 주세요')
  if (palette.size > 64) throw new Error('프로필과 재질의 팔레트를 합하면 64색이 넘습니다')
  if (saved.length) await writeJsonAtomic(inputPath(asset), { schemaVersion: 1, choices: saved } satisfies AssetInputsFile)
}

export async function latestAssetInput(asset: AssetHandle, ref: AssetInputRef): Promise<{ ref: AssetInputRef; source: AssetHandle } | null> {
  const source = await openAsset(asset.lib, ref.assetId)
  const stageId = isMotionDesignSource(source, ref) ? ref.stageId : await pictureStageOf(source)
  const version = await new StageStore(source, stageId).latestVersion()
  return version ? { source, ref: { assetId: ref.assetId, stageId, version: version.version, hash: version.documentHash, slot: ref.slot } } : null
}

export async function assetInputViews(asset: AssetHandle, used: InputRef[]): Promise<AssetInputView[]> {
  const choices = await readAssetInputs(asset)
  const slots = await assetInputSlots(asset)
  return Promise.all(choices.map(async (choice) => {
    const input = used.filter(isAssetInputRef).find(({ slot }) => slot === choice.slot)
    const label = slots.find(({ id }) => id === choice.slot)?.label ?? choice.slot
    const base = { slot: choice.slot, label, used: input ?? null, pick: input?.pick ?? choice.pick ?? null }
    try {
      const latest = await latestAssetInput(asset, input ?? choiceRef(choice))
      const meta = latest?.source.meta ?? (await openAsset(asset.lib, choice.assetId)).meta
      return { ...base, source: { assetId: meta.assetId, name: meta.name, kind: meta.kind }, latest: latest?.ref ?? null, problem: null }
    } catch {
      const name = choice.name ?? choice.assetId
      return { ...base, source: null, latest: null, problem: `입력 에셋 「${name}」${wordJosa(name, '을', '를')} 찾을 수 없습니다.` }
    }
  }))
}

export async function pinnedAssetInputs(asset: AssetHandle, from: { inputs: InputRef[] }): Promise<AssetInputRef[]> {
  const found = new Map<string, AssetInputRef>()
  const visited = new Set<string>()
  const visit = async (inputs: InputRef[]): Promise<void> => {
    for (const input of inputs) {
      if (isAssetInputRef(input)) {
        if (!found.has(input.slot)) found.set(input.slot, input)
        continue
      }
      if (input.assetId !== asset.meta.assetId) continue
      const key = `${input.stageId}:${input.version}:${input.hash}`
      if (visited.has(key)) continue
      visited.add(key)
      const version = await new StageStore(asset, input.stageId).readVersion(input.version)
      if (version.documentHash !== input.hash) throw new Error('앞 판의 기록과 그림 해시가 다릅니다')
      await visit(version.inputs)
    }
  }
  await visit(from.inputs)
  return [...found.values()]
}

export async function copyAssetPicture(asset: AssetHandle, source: AssetHandle, blob: Extract<AssetOutput, { shape: 'picture' }>['picture']) {
  const bytes = await source.blobs.get(blob)
  return { bytes, blob: await asset.blobs.put(bytes, 'png') }
}

export async function tilesetMaterialUpdates(asset: AssetHandle): Promise<TilesetMaterialUpdate[]> {
  const stage = new StageStore<PixelDocument>(asset, TILESET_FINISH_STAGE)
  const confirmed = await stage.latestVersion()
  if (!confirmed) return []
  const draft = await stage.hasDraft() ? await stage.readDraft() : null
  const ready = draft?.document.finish?.kind === 'tileset' && draft.origin && !draft.origin.pending ? draft.origin : confirmed
  const used = await pinnedAssetInputs(asset, ready)
  const views = await assetInputViews(asset, used)
  return views.flatMap(({ slot, used, latest, source }) =>
    (slot === 'upper' || slot === 'lower') && used && latest && source && latest.version > used.version
      ? [{ slot, name: source.name, latest }] : [])
}
