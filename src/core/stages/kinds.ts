/**
 * M6a-core: the stages of items, props and effects. The graph comes from the kind registry
 * (`src/core/kinds/registry.ts`) and the request file the asset was made with; characters keep `characterGraph`.
 * Explained in docs/contracts/m6a-kinds.md 1–2절.
 */

import { exitSetClash, libraryExitSets } from '../kinds/exitSets'
import { scenePrompt } from '../../shared/gameScene'
import { join } from 'node:path'
import { assetViewpoint } from '../../shared/mannequin'
import { drawingProfile } from '../profile'
import { createAsset, openAsset, type AssetHandle } from '../asset'
import { framePng, holderPicture } from '../kinds/run'
import { effectCutHasDrawing, effectCutMark, hasPixels } from '../kinds/effectBetween'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { opaqueBox } from '../../shared/mannequinHandles'
import { blankImage, decodePng, encodePng, type Rgba } from '../png'
import { BACKGROUND_PAINT_STAGE, type PaintDocument, type PaintSize } from '../../shared/paint'
import type { BlobStore } from '../blobs'
import { decodePaintPng, paintDocumentFromImage } from '../methods/paint/tiles'
import { resize } from '../methods/paint/runPixels'
import { addBackgroundReference } from '../methods/paint/runDesign'
import type { EffectFramesView } from '../../shared/effectStage'
import type { PixelDocument } from '../methods/pixel/document'
import type { BlobRef } from '../blobs'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { KIND_STAGES, isM6aKind, withCanvas, type KindRequestFile } from '../kinds/registry'
import { TILE_KIND_STAGES, isTileKind } from '../kinds/tileStages'
import type { TileKindRequestFile } from '../kinds/tileRegistry'
import { materialVariantStrip, readFinishedMaterial, readPropPalette, writeAssetInputs } from './assetInputs'
import { listAssetIds, openLibrary, readProfile } from '../library'
import { getMethod } from '../method'
import { StageStore } from '../stage'
import { withStageLock } from '../stageLock'
import { hashJson } from '../hash'
import { readStartShape } from '../startShapes'
import { wordJosa } from '../../shared/korean'
import { defaultPropCollision, effectAnchor, type EffectPlacement, kindSettingsProblem } from '../../shared/kinds'
import { PANEL_FINISH } from '../kinds/finishChanges'
import { DIRECTIONS_STAGE, RIG_STAGES } from '../../shared/rig'
import { TILESET_MOTION_STAGE, isBoxWall, tilesetDrawsPack, tileUsesLight, type CoverPlan, type TileKindFinish } from '../../shared/tileKinds'
import { EFFECT_FRAMES_STAGE, KIND_JUDGED_STAGES, PROP_FINISH_STAGE, PROP_LAYERS_STAGE, PROP_STATES_STAGE, WEAPON_POSES, propCanvas, withoutPropShadow, type EdgeBox, type KindAssetRequest, type KindFinish, type KindPanelView, type KindSettings } from '../../shared/kinds'
import { gameLabel, type StageCheck, type StageDef, type StageDefaults, type StageGraph, type StageId } from '../../shared/stages'
import { EFFECT_VALUES_METHOD } from '../../shared/effects/editor'
import { EFFECT_LAYERED_TEMPLATES, LAYERED_TEMPLATES, type EffectLayeredRequest, type LayeredRequest } from '../../shared/layered/types'
import { effectLayeredFromOwn, emptiedLayers } from '../../shared/layered/templates'
import { layeredProblems } from '../../shared/layered/validate'
import { START_SHAPES } from '../../shared/effects/params'
import { createEffectValues } from '../methods/effectValues'
import { createUiAsset } from '../methods/ui'
import { effectLayersDocument, layeredStageView } from '../kinds/layeredStages'
import { addStartingPicture, characterGraph, defaultsFor, profilePicture, startingPicture, withViewpoint } from './character'
import { pngUrl } from './pictures'
import { tileMotionView, type TileMotionRun } from './tileMotion'
import { propStatesView } from './propStates'
import { chosenPalette, withPalette } from './paletteChoice'
import { pinAssetStyle, withStyleLock } from '../styles'
import type { AssetStyleSelection } from '../../shared/styles'

/** What the finishing script left beside its checks (`saveStageArtifacts`, under the judged document's hash). */
export interface KindArtifacts {
  /** 05 소품: the box from the lowest three opaque rows. */
  suggestedCollision: EdgeBox | null
  found?: number
  tileSourceHash?: string
  /** W95 box wall 마무리: the floor version its floor checks were judged on (null: no floor). Left out for other walls. */
  wallFloor?: string | null
  /** Wall strips produced by rechecking this exact drawing. */
  wallPieces?: NonNullable<Extract<TileKindFinish, { kind: 'wall' }>['pieces']>
  /** Review pictures with the label the screen shows. */
  review: { label: string; blob: BlobRef }[]
  /** M41 06 움직임: the numbers of the tileset-motion run (contract 4-1) with its mask and cut sheets. */
  tileMotion?: TileMotionRun
}

const requestPath = (asset: AssetHandle): string => join(asset.dir, 'kind-request.json')

/** The request file of an item, prop or effect, or null for characters and for pictures brought in without one. */
export async function readKindRequest(asset: AssetHandle): Promise<(KindRequestFile & Partial<AssetStyleSelection>) | null> {
  if (!isM6aKind(asset.meta.kind) || asset.meta.method !== 'pixel') return null
  const path = requestPath(asset)
  if (!await exists(path)) return null
  const file = await readJson(path) as KindRequestFile
  if (file.settings.kind === 'prop') file.settings.prop = withoutPropShadow(file.settings.prop)
  return file
}

export async function readTileRequest(asset: AssetHandle): Promise<(TileKindRequestFile & Partial<AssetStyleSelection>) | null> {
  if (!isTileKind(asset.meta.kind) || asset.meta.method !== 'pixel') return null
  const path = requestPath(asset)
  return await exists(path) ? await readJson(path) as TileKindRequestFile : null
}

export async function readTileDrawingRequest(asset: AssetHandle) {
  const tile = await readTileRequest(asset)
  if (!tile || tile.settings.kind !== 'tileset' || !asset.meta.nativeTiles || !tilesetDrawsPack(tile.settings.tileset)) return tile
  const { tileSize, view } = tile.settings.tileset
  const colors = tile.palette?.colors
  const defaults = !tile.defaults.palette && colors?.length
    ? { ...tile.defaults, palette: colors, maxColors: colors.length }
    : tile.defaults
  return { ...tile, defaults, settings: { kind: 'material', material: { tileSize, view, repeat: 'both', variants: 4 } } as TileKindRequestFile['settings'] }
}

/** The stages of any asset: characters from `characterGraph`, the M6a kinds from the registry. */
export async function stageGraph(asset: AssetHandle): Promise<StageGraph> {
  const method = getMethod(asset.meta.method)
  if (method.graph) return method.graph(asset)
  const tile = await readTileRequest(asset)
  if (tile) {
    const graph = TILE_KIND_STAGES[tile.settings.kind].graph(asset, tile)
    // M41 1-3: 06 is sent only once it has a confirmed version; until then the confirmed 05 goes out as before.
    if (graph.exportStage !== TILESET_MOTION_STAGE || await new StageStore(asset, TILESET_MOTION_STAGE).latestVersion()) return graph
    return { ...graph, exportStage: graph.stages.at(-1)!.inputs[0] }
  }
  const request = await readKindRequest(asset)
  if (!request || !isM6aKind(asset.meta.kind)) {
    const [graph, exportStage] = [characterGraph(asset), await bundleStage(asset)]
    // W126: 07 is drawn on the same 기준 판, so a motion needs no 부위 for its other directions either.
    return { ...graph, exportStage, stages: graph.stages.map((def) => def.id === DIRECTIONS_STAGE ? { ...def, inputs: [exportStage] } : def) }
  }
  const graph = KIND_STAGES[asset.meta.kind].graph(asset, request)
  // W160: as with 움직임, the confirmed 05 goes out alone until the state pictures are confirmed once.
  if (graph.exportStage !== PROP_STATES_STAGE || await new StageStore(asset, PROP_STATES_STAGE).latestVersion()) return graph
  return { ...graph, exportStage: PROP_FINISH_STAGE }
}

/**
 * A character's bundle stage: 06 부위 with a part rig (M5), else the drawing method's (04 손질). A part rig takes over only
 * once its first 06 is confirmed; until then the bundle goes out from 04 (M12c for a rig added later, W99 k4 for one chosen
 * when the character was made), the same 기준 판 motions are planned on (`basisReference`).
 */
export async function bundleStage(asset: AssetHandle): Promise<StageId> {
  const drawn = getMethod(asset.meta.method).exportStage
  if (asset.meta.method !== 'pixel' || !asset.meta.partRig) return drawn
  if (!(await new StageStore(asset, RIG_STAGES[1]).latestVersion())) return drawn
  return RIG_STAGES[1]
}

/** The stage that is sent to the game and shown in the library list: the kind graph's, or the character's bundle stage. */
export async function exportStageOf(asset: AssetHandle): Promise<StageId> {
  return (await stageGraph(asset)).exportStage ?? await bundleStage(asset)
}

/** The stage whose picture stands for the asset in lists and as another asset's input: a prop with states shows its present look. */
export async function pictureStageOf(asset: AssetHandle): Promise<StageId> {
  const stage = await exportStageOf(asset)
  return stage === PROP_STATES_STAGE ? PROP_FINISH_STAGE : stage
}

const coverPath = (material: AssetHandle): string => join(material.dir, 'cover-plan.json')

/** Only a missing file (null) permits an old window's local plan. A consumed plan returns undefined. */
export async function readCoverPlan(material: AssetHandle): Promise<CoverPlan | null | undefined> {
  const file = await readJson(coverPath(material)).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  }) as { plan: CoverPlan; pendingAssetId?: string; madeAssetId?: string } | null
  if (file === null) return null
  if (file.madeAssetId || !file.plan) return
  if (file.pendingAssetId && (await listAssetIds(material.lib)).includes(file.pendingAssetId)) return
  const { journey, ...plan } = file.plan
  return journey === 'ai-tile' || journey === 'join-materials' ? file.plan : plan
}

export async function cancelTileJourney(material: AssetHandle): Promise<void> {
  await withStageLock(join(material.dir, '.cover.lock'), async () => {
    if ((await readCoverPlan(material))?.journey) await writeJsonAtomic(coverPath(material), {})
  })
}

async function backgroundDocument(size: PaintSize, blobs: BlobStore, source: Rgba | undefined, pixel: boolean): Promise<PaintDocument> {
  const { width, height } = size
  if (source && source.width === width && source.height === height) return paintDocumentFromImage(source, blobs, '배경')
  const canvas = blankImage(width, height)
  if (source) {
    const scale = Math.min(width / source.width, height / source.height)
    const picture = pixel ? source : resize(source, Math.max(1, Math.round(source.width * scale)), Math.max(1, Math.round(source.height * scale)))
    const left = Math.floor((width - picture.width) / 2)
    const top = Math.floor((height - picture.height) / 2)
    for (let y = 0; y < picture.height; y++) {
      const row = y * picture.width * 4
      canvas.data.set(picture.data.subarray(row, row + picture.width * 4), ((top + y) * width + left) * 4)
    }
  }
  return paintDocumentFromImage(canvas, blobs, '배경')
}

export async function createKindAsset(input: KindAssetRequest): Promise<{ asset: AssetHandle; defaults: StageDefaults; note?: string }> {
  const name = input.name.trim()
  const request = input.request.trim()
  const kind = input.settings.kind
  const method = getMethod(input.method ?? 'pixel')
  if (kind === 'background' && method.id !== 'paint') throw new Error('배경은 2D 그림에서 만듭니다.')
  const effectValues = method.id === EFFECT_VALUES_METHOD
  if (!name || (!request && kind !== 'background' && kind !== 'ui' && !effectValues && !input.startingPng && !input.startingDesign)) throw new Error('에셋 이름과 요청 글을 적어 주세요')
  if (method.kindSettingsProblem) {
    const problem = method.kindSettingsProblem(kind, input.settings)
    if (problem) throw new Error(problem)
  } else if (method.id !== 'pixel') {
    throw new Error('이 방식은 그림을 가져와 만들 수 있습니다.')
  }
  if (kind !== 'background' && kind !== 'ui' && !isM6aKind(kind) && !isTileKind(kind)) throw new Error('만들 수 없는 종류입니다')
  if (input.gameId !== null && (!input.gameId || input.gameId.startsWith('.') || /[/\\]/.test(input.gameId))) {
    throw new Error('게임 프로필 ID가 올바르지 않습니다')
  }
  const lib = await openLibrary(input.root)
  const start = await startingPicture(input.root, input)
  const profile = input.gameId === null ? null : await readProfile(lib, input.gameId)
  if (profile && input.profileVersion !== undefined && profile.version !== input.profileVersion) {
    const name = gameLabel(profile)
    throw new Error(`게임 프로필 ${name}${wordJosa(name, '이', '가')} 화면에 보인 ${input.profileVersion}판에서 ${profile.version}판으로 바뀌어 만들지 않았습니다. 바뀐 프로필을 보고 다시 만들어 주세요.`)
  }
  const viewpoint = kind === 'item' || kind === 'effect' ? assetViewpoint(profile, input) : undefined
  if (effectValues) {
    if (input.startShape !== undefined && !START_SHAPES.includes(input.startShape)) throw new Error('시작 모양을 다시 골라 주세요.')
    const base = withViewpoint(defaultsFor(profile), assetViewpoint(profile, input))
    const palette = await chosenPalette(lib, input.palette, base)
    const shape = input.startShapeId ? await readStartShape(lib, input.startShapeId) : null
    const asset = await createEffectValues(lib, {
      name, description: request, profile, palette, viewpoint, startShape: input.startShape, plannedAs: input.plannedAs,
      document: shape ? { layers: shape.layers } : undefined
    })
    return { asset, defaults: withPalette(base, palette) }
  }
  if (input.settings.kind === 'ui') {
    const problem = kindSettingsProblem(input.settings)
    if (problem) throw new Error(problem)
    const base = defaultsFor(profile)
    const palette = await chosenPalette(lib, input.palette, base)
    const { parts } = input.settings.ui
    return { asset: await createUiAsset(lib, { name, request, parts, profile, palette, plannedAs: input.plannedAs }), defaults: withPalette(base, palette) }
  }
  const layered = input.layered ? layeredRequest(input.layered, input.settings) : undefined
  // M38 3-1: a layered effect keeps only the canvas of the effect settings; the frame fields are fixed.
  let settings = input.settings
  if (settings.kind === 'prop') settings = { kind: 'prop', prop: withoutPropShadow(settings.prop) }
  if (layered && settings.kind === 'effect') {
    settings = { kind: 'effect', effect: { ...settings.effect, frameCount: 1, durationMs: 1000, loop: true } }
  }
  if (settings.kind === 'door') {
    const { wall, view } = settings.door
    const source = /^[\w-]+$/.test(wall) ? await openAsset(lib, wall).catch(() => null) : null
    const chosen = source && (await readTileRequest(source))?.settings
    if (chosen?.kind !== 'wall' || !isBoxWall(chosen.wall) || chosen.wall.view !== view) {
      throw new Error('문틀 벌과 시점이 같은 상자 안 벽 세트를 골라 주세요.')
    }
  }
  if (settings.kind === 'wall' && isBoxWall(settings.wall) && settings.wall.floor) {
    const floor = /^[\w-]+$/.test(settings.wall.floor) ? await openAsset(lib, settings.wall.floor).catch(() => null) : null
    if (floor?.meta.kind !== 'material' && floor?.meta.kind !== 'tileset') throw new Error('견본 방의 바닥은 이 라이브러리의 재질이나 타일셋으로 골라 주세요')
  }
  // W96: a 문틀 벌's set name is its own (a door frame prop may not take one either).
  const exitSet = settings.kind === 'door' ? settings.door.exitSet : settings.kind === 'prop' ? settings.prop.exitSet : undefined
  if (exitSet) {
    const clash = exitSetClash(await libraryExitSets(lib), exitSet, settings.kind === 'door' ? 'door' : 'prop')
    if (clash) throw new Error(clash)
  }
  const nativeTileset = settings.kind === 'tileset' && (input.nativeTiles === true || input.coverPlan?.journey === 'ai-tile' || input.coverPlan?.journey === 'join-materials')
  let materialColors: string[] | undefined
  if (nativeTileset && settings.kind === 'tileset') {
    const { upper, lower, layout, tileSize, motion } = settings.tileset
    if (start || (lower.source === 'empty' && (layout !== 16 || motion))) {
      throw new Error('한 칸 크기의 확정 재질로 시작해 주세요.')
    }
    for (const [slot, choice] of [['upper', upper], ['lower', lower]] as const) {
      if (choice.source === 'empty') continue
      const pin = input.assetInputs?.find((input) => input.slot === slot)
      if (choice.source !== 'asset' || pin?.assetId !== choice.assetId) throw new Error('한 칸 크기의 확정 재질을 골라 주세요.')
      const { doc } = await readFinishedMaterial(lib, pin.version)
      if (doc.width !== tileSize || doc.height !== tileSize) throw new Error(`재질의 한 칸을 ${tileSize}×${tileSize}px로 맞춰 주세요.`)
      materialColors = [...new Set([...(materialColors ?? []), ...doc.palette])]
    }
  }
  const { fit, ...drawingDefaults } = settings.kind === 'background'
    ? withCanvas(profile, settings.background.size, settings.background.size.height, 'object')
    : settings.kind === 'material' || settings.kind === 'tileset' || settings.kind === 'wall' || settings.kind === 'door'
    ? TILE_KIND_STAGES[settings.kind].defaults(settings, profile)
    : KIND_STAGES[settings.kind].defaults(settings, profile, method.id)
  const kindDefaults: StageDefaults & Pick<KindAssetRequest, 'scene'> = viewpoint ? withViewpoint(drawingDefaults, viewpoint) : drawingDefaults
  const propColors = settings.kind === 'prop' && input.propPalette ? await readPropPalette(lib, input.propPalette) : null
  const usesScene = settings.kind === 'tileset' || settings.kind === 'wall' || settings.kind === 'door'
    ? tileUsesLight(settings)
    : settings.kind !== 'background' && !(settings.kind === 'effect' && layered)
  if (input.scene && usesScene) kindDefaults.scene = input.scene
  const palette = propColors ? { colors: propColors } : await chosenPalette(lib, input.palette, kindDefaults) ?? (materialColors?.length ? { colors: materialColors } : null)
  const defaults = propColors ? { ...kindDefaults, palette: propColors, maxColors: propColors.length } : withPalette(kindDefaults, palette)
  const madeFor = settings.kind === 'item' ? settings.item.madeFor : settings.kind === 'wall' ? settings.wall.actor : null
  if (madeFor) {
    const holder = /^[\w-]+$/.test(madeFor) ? await openAsset(lib, madeFor).catch(() => null) : null
    if (holder?.meta.kind !== 'character') throw new Error('들 캐릭터는 이 라이브러리의 캐릭터 에셋으로 골라 주세요')
  }
  const styleRef = !(kind === 'effect' && layered) ? input.styleRef : null
  const backgroundSource = settings.kind === 'background' && start ? decodePaintPng(start.bytes) : undefined
  const backgroundReference = settings.kind === 'background' && settings.background.pixel && backgroundSource &&
    (backgroundSource.width > settings.background.size.width || backgroundSource.height > settings.background.size.height)
  const backgroundDesign = kind === 'background' && (!!backgroundReference || (!!request && !(backgroundSource && settings.kind === 'background' && settings.background.pixel)))
  const create = (material?: AssetHandle) => createAsset(lib, { name, kind, method: method.id, plannedAs: input.plannedAs, viewpoint, backgroundDesign, nativeTiles: kind === 'material' || nativeTileset, profile: profile && { gameId: profile.gameId, version: profile.version } }, async (staged) => {
    const style = styleRef ? await pinAssetStyle(staged, styleRef) : {}
    const references: KindRequestFile['references'] = []
    const pictures = kind === 'item' ? profile?.items ?? [] : []
    for (const entry of pictures) references.push({ name: entry.name, blob: await staged.blobs.put(await profilePicture(lib, entry), 'png') })
    if (kind === 'material' && input.startingDesign && start) {
      references.push({ name: '재질 참고 그림', blob: await staged.blobs.put(start.bytes, 'png') })
    }
    if (input.materialReference) {
      if (kind !== 'wall' && kind !== 'door') throw new Error('재질 참고는 벽 세트와 문틀 벌에서 고를 수 있습니다.')
      const { source, bytes } = await materialVariantStrip(lib, input.materialReference)
      references.push({ name: `재질 「${source.meta.name}」 · 무늬와 색만 참고하고 이 격자에 새로 그립니다`, blob: await staged.blobs.put(bytes, 'png') })
    }
    if (backgroundDesign && start && !backgroundReference) references.push({ name: '배경 참고 그림', blob: await staged.blobs.put(start.bytes, 'png') })
    const cues = method.id === 'paint' && kind !== 'background' ? scenePrompt(kind, defaults) : ''
    const file = { schemaVersion: 1, request: cues ? [request, cues].join('\n\n') : request, settings, defaults, fit, profile: drawingProfile(profile), references, ...(palette ? { palette } : {}), ...(layered ? { layered } : {}), ...style }
    await writeJsonAtomic(requestPath(staged), file)
    if (kind === 'material' && input.coverPlan) await writeJsonAtomic(coverPath(staged), { plan: input.coverPlan })
    // M38 3-2: the one 레이어 편집 stage has no input, so its first draft is made here.
    if (layered && settings.kind === 'effect') {
      await new StageStore<PixelDocument>(staged, PROP_LAYERS_STAGE).createDraft(effectLayersDocument(file as KindRequestFile, defaults.palette ?? []), 'human')
    }
    await writeAssetInputs(staged, input.assetInputs ?? [])
    if (settings.kind !== 'background') {
      if (kind !== 'material' || !input.startingDesign) await addStartingPicture(staged, start?.bytes, start?.note)
    } else if (!backgroundDesign) {
      const doc = await backgroundDocument(settings.background.size, staged.blobs, backgroundSource, !!settings.background.pixel)
      await new StageStore<PaintDocument>(staged, BACKGROUND_PAINT_STAGE).createDraft(doc, 'human')
    } else if (backgroundReference && start && backgroundSource) {
      await addBackgroundReference(staged, start.bytes, backgroundSource)
    }
    // createAsset publishes by renaming the hidden directory immediately after this callback.
    if (material) await writeJsonAtomic(coverPath(material), { plan: input.coverFrom?.plan ?? input.coverPlan, pendingAssetId: staged.meta.assetId })
  })
  const publish = (material?: AssetHandle) => styleRef ? withStyleLock(lib, () => create(material)) : create(material)
  const plan = input.coverFrom?.plan ?? (settings.kind === 'tileset' ? input.coverPlan : undefined)
  if (!plan) return { asset: await publish(), defaults }

  const tileset = settings.kind === 'tileset' ? settings.tileset : null
  if ((plan.journey === 'join-materials' && (!plan.join || (tileset && tileset.lower.source !== 'asset'))) ||
      (plan.journey !== 'join-materials' && tileset?.lower.source !== 'empty')) {
    throw new Error('타일셋에 쓸 재질을 확인해 주세요.')
  }
  const source = tileset?.[plan.join?.side ?? 'upper']
  const materialId = input.coverFrom?.materialId ?? (source?.source === 'asset' ? source.assetId : '')
  if (!/^[\w-]+$/.test(materialId) || (input.coverFrom && (settings.kind !== 'material' || plan.journey !== 'join-materials'))) {
    throw new Error('타일셋에 쓸 재질을 확인해 주세요.')
  }
  const material = await openAsset(lib, materialId)
  return withStageLock(join(material.dir, '.cover.lock'), async () => {
    const saved = await readCoverPlan(material)
    const adoptLegacy = saved === null && input.legacyCoverPlan
    if (!adoptLegacy && (!saved || hashJson(saved) !== hashJson(plan))) throw new Error('덮개 계획이 바뀌었거나 이미 만들었습니다. 재질을 다시 열어 주세요.')
    const asset = await publish(material)
    try {
      await writeJsonAtomic(coverPath(material), { ...(!plan.journey && { plan }), madeAssetId: asset.meta.assetId })
    } catch {
      return { asset, defaults, note: '덮개는 만들었지만 재질에 완료 표시를 남기지 못했습니다. 재질을 다시 열면 저장한 ID로 덮개를 확인합니다.' }
    }
    return { asset, defaults }
  })
}

/**
 * M37 (m37-layers.md 3-1): the `layered` field of a new prop, checked. A door frame is refused; a template of my own
 * keeps its layers with every picture left empty.
 */
export function layeredRequest(value: LayeredRequest | EffectLayeredRequest, settings: KindSettings): LayeredRequest | EffectLayeredRequest {
  if (settings.kind === 'effect') return effectLayeredRequest(value, settings.effect)
  if (settings.kind !== 'prop') throw new Error('레이어로 만들기는 소품과 이펙트에서 쓸 수 있습니다.')
  if (settings.prop.exitFrame) throw new Error('문틀 소품은 레이어로 만들 수 없습니다.')
  if (!LAYERED_TEMPLATES.some((t) => t === value.template)) throw new Error('이 템플릿은 이펙트용입니다. 소품 템플릿을 다시 골라 주세요.')
  if (value.own && 'anchor' in value.own) throw new Error('이 템플릿은 이펙트용입니다. 소품 템플릿을 다시 골라 주세요.')
  if (!value.own) return { template: value.template }
  const layers = emptiedLayers(value.own.layers)
  const problems = layeredProblems({ version: 1, canvas: propCanvas(settings.prop), layers })
  if (problems.length) throw new Error(problems[0])
  return { template: 'empty', own: { id: value.own.id, name: value.own.name, layers } }
}

/** M38 (m38-effect-layers.md 3-1): the `layered` field of a new effect, checked; an own template keeps its play and anchor. */
function effectLayeredRequest(value: LayeredRequest | EffectLayeredRequest, effect: { frameWidth: number; frameHeight: number }): EffectLayeredRequest {
  const template = EFFECT_LAYERED_TEMPLATES.find((t) => t === value.template)
  if (!template) throw new Error('이 템플릿은 소품용입니다. 이펙트 템플릿을 다시 골라 주세요.')
  if (!value.own) return { template }
  if (!('anchor' in value.own)) throw new Error('이 템플릿은 소품용입니다. 이펙트 템플릿을 다시 골라 주세요.')
  const { id, name, anchor, canvas } = value.own
  const layers = emptiedLayers(value.own.layers)
  const problems = layeredProblems(effectLayeredFromOwn({ anchor, canvas, layers }, { width: effect.frameWidth, height: effect.frameHeight }), { kind: 'effect' })
  if (problems.length) throw new Error(problems[0])
  return { template: 'empty', own: { id, name, anchor: { ...anchor }, canvas: { ...canvas }, layers } }
}

/**
 * Blocks confirming a finishing stage until its script has judged this very draft (`judged`: checks saved for its hash).
 * `judgedBefore`: it judged an earlier draft, so the row reads 「다시 검사 필요」 and the stage screen's 다시 검사 turns on.
 */
export function finishRunCheck(def: StageDef, judged: boolean, judgedBefore: boolean, frameId: string): StageCheck[] {
  if (!KIND_JUDGED_STAGES.includes(def.id)) return []
  const text = judged ? '이 작업본을 검사했습니다.'
    : judgedBefore ? '검사한 뒤 작업본이 바뀌었습니다. 다시 검사해 주세요.' : `${def.label}${wordJosa(def.label, '을', '를')} 실행해 주세요.`
  return [{
    id: 'finish-run', label: '마무리 검사', level: 'block', ok: judged,
    text, amount: judged ? '검사함' : judgedBefore ? '다시 검사 필요' : '검사 전', cells: [], cellCount: 0, frameId, candidateId: null, proposalId: null
  }]
}

/** The edited cut count for 04 프레임, falling back to the original request for older drafts. */
export async function effectFrameCount(asset: AssetHandle, def: StageDef, editedCount?: number): Promise<number | null> {
  if (def.id !== EFFECT_FRAMES_STAGE) return null
  if (editedCount !== undefined) return editedCount
  const request = await readKindRequest(asset)
  return request?.settings.kind === 'effect' ? request.settings.effect.frameCount : null
}

/** 04 프레임 holds as many cuts as the request asked for. */
export function effectFramesCheck(wanted: number | null, frames: number, frameId: string): StageCheck[] {
  if (wanted === null) return []
  const ok = frames === wanted
  return [{
    id: 'frame-count', label: '프레임 수', level: 'block', ok,
    text: ok ? '요청한 장 수만큼 있습니다.' : frames < wanted ? `요청한 ${wanted}장 가운데 ${frames}장만 있습니다. 프레임을 실행해 나머지를 그려 주세요.` : `요청한 ${wanted}장보다 ${frames - wanted}장 많습니다.`,
    amount: `${frames}/${wanted}장`, cells: [], cellCount: 0, frameId, candidateId: null, proposalId: null
  }]
}

/**
 * 흠 14: an item, prop or effect 05 draft without its finishing values (a draft started again from a new 04) cannot be
 * sent, so it is not confirmed either: the values come from running 05 (or are carried over when starting again).
 */
export function finishValuesCheck(def: StageDef, finish: KindFinish | null | undefined, frameId: string): StageCheck[] {
  const expected = def.kindPanel && def.kindPanel !== 'poses' && def.kindPanel !== 'states' ? PANEL_FINISH[def.kindPanel] : null
  if (!expected) return []
  const ok = finish?.kind === expected
  return [{
    id: 'finish-values', label: '마무리 값', level: 'block', ok,
    text: ok ? '마무리 값이 있습니다.' : `마무리 값이 없습니다. ${def.label}${wordJosa(def.label, '을', '를')} 실행해 값을 정해 주세요.`,
    amount: ok ? '있음' : '없음', cells: [], cellCount: 0, frameId, candidateId: null, proposalId: null
  }]
}

/** 06 자세 is confirmed only with all eight points marked on four different cuts, and no other cut (2-4절). */
export function posesPointsCheck(def: StageDef, finish: KindFinish | null | undefined, frames: number, frameId: string): StageCheck[] {
  if (def.kindPanel !== 'poses') return []
  const cells = finish?.kind === 'poses' ? WEAPON_POSES.map((pose) => finish.poses[pose]) : []
  const marked = cells.reduce((n, cell) => n + (cell.grip ? 1 : 0) + (cell.tip ? 1 : 0), 0)
  const distinct = new Set(cells.map((cell) => cell.frameId)).size === WEAPON_POSES.length
  const four = frames === WEAPON_POSES.length
  const ok = marked === WEAPON_POSES.length * 2 && distinct && four
  const text = cells.length === 0 ? '자세를 실행해 네 자세를 그려 주세요.'
    : !distinct ? '네 자세가 서로 다른 컷을 가리켜야 합니다.'
      : !four ? `자세는 자세마다 한 컷씩 네 컷이어야 합니다(지금 ${frames}컷). 「네 자세 다시」로 다시 그려 주세요.`
      : ok ? '네 자세에 잡는 점과 끝점이 모두 있습니다.' : '네 자세에 잡는 점과 끝점을 찍어 주세요.'
  return [{
    id: 'pose-points', label: '자세의 점', level: 'block', ok, text,
    amount: `${marked}/${WEAPON_POSES.length * 2}점`, cells: [], cellCount: 0, frameId, candidateId: null, proposalId: null
  }]
}

/** The confirmed icon's length as the pose check measures it (kinds_item.py icon_length), or null without a grip. */
async function iconLength(asset: AssetHandle, icon: PixelDocument): Promise<number | null> {
  if (icon.finish?.kind !== 'item' || !icon.finish.grip) return null
  const { grip } = icon.finish
  const { width, data } = decodePng(await framePng(asset, icon))
  let length = 0
  for (let i = 0; i < data.length / 4; i++) {
    if (data[i * 4 + 3] === 255) length = Math.max(length, Math.hypot(i % width - grip.x, Math.floor(i / width) - grip.y))
  }
  return length || null
}

/** The four poses' pictures and the icon's length their points are measured by: the draft's, or a run result's. */
export async function poseCutsView(asset: AssetHandle, document: PixelDocument, icon?: PixelDocument | null) {
  return {
    poseCuts: await Promise.all(document.frames.map(async ({ id }) => {
      const png = await framePng(asset, document, id)
      return { id, preview: pngUrl(png), bottom: (opaqueBox(decodePng(png))?.bottom ?? -1) + 1 }
    })),
    poseHold: icon?.finish?.kind === 'item' ? icon.finish.hold : undefined,
    iconLength: icon ? await iconLength(asset, icon) : null
  }
}

/** What the kind panel beside the picture shows. `finish`: the draft's values, or the latest version's without a draft. */
export async function kindPanelView(
  asset: AssetHandle, def: StageDef, saved: KindArtifacts | undefined, firstRun: boolean, finish: KindFinish | null,
  more: Pick<KindPanelView, 'lastFinishEdit' | 'lastFinishEditId' | 'firstCut'>, document?: PixelDocument, icon?: PixelDocument
): Promise<KindPanelView | undefined> {
  if (!def.kindPanel) return
  const request = await readKindRequest(asset)
  const tile = await readTileDrawingRequest(asset)
  const item = request?.settings.kind === 'item' ? request.settings.item : null
  const holder = (def.kindPanel === 'item' || def.kindPanel === 'poses') && item?.held && item.madeFor
    ? await holderPicture(asset, item.madeFor, true).catch(() => null) : null
  return {
    panel: def.kindPanel, firstRun, ...more,
    finish: finish ?? (document && def.kindPanel === 'item' ? { kind: 'item', grip: null } : null),
    ...(holder && { holder: { itemId: asset.meta.assetId, name: holder.name, base: holder.base, facings: holder.facings,
      motions: holder.motions } }),
    ...(request?.settings.kind === 'item' ? { held: request.settings.item.held } : {}),
    ...(tile && { tileSettings: tile.settings, found: saved?.found }),
    ...(tile && document?.finish && tile.settings.kind !== 'wall' && {
      tileCuts: await Promise.all(document.frames.map(async ({ id }) => ({ id, preview: pngUrl(await framePng(asset, document, id)) })))
    }),
    ...(def.kindPanel === 'poses' && document && {
      ...await poseCutsView(asset, document, icon)
    }),
    ...((def.kindPanel === 'prop' || def.kindPanel === 'states') && request && { propStates: await propStatesView(asset, request) }),
    ...(def.kindPanel === 'layers' && document && request && { layered: await layeredStageView(asset, def.id, document, request) }),
    ...(def.kindPanel === 'tile-motion' && document && { tileMotion: await tileMotionView(asset, document, saved) }),
    ...(def.kindPanel === 'effect-frames' && document && request?.settings.kind === 'effect' && {
      effectFrames: await effectFramesView(asset, document, request.settings.effect.loop, request.settings.effect.placement)
    }),
    ...(request?.copiedFrom && { copiedFrom: { name: request.copiedFrom.name, version: request.copiedFrom.source.version, anchor: request.copiedFrom.anchor } }),
    suggestedCollision: saved?.suggestedCollision ?? null,
    defaultCollision: request?.settings.kind === 'prop' ? defaultPropCollision(request.settings.prop) : null,
    tileSize: request?.settings.kind === 'prop' ? request.settings.prop.tileSize : null,
    review: await Promise.all((saved?.review ?? []).map(async ({ label, blob }) => ({ label, image: pngUrl(await asset.blobs.get(blob)) })))
  }
}

/** M33b: the cuts of an effect's 04 프레임 with their times (pictures with the effect layers, as the game shows them). */
export async function effectFramesView(asset: AssetHandle, document: PixelDocument, loop: boolean, placement?: EffectPlacement): Promise<EffectFramesView> {
  const anchor = document.finish?.kind === 'effect' ? document.finish.anchor
    : effectAnchor(document.width, document.height, placement ?? 'rise', asset.meta.viewpoint)
  const cuts = (doc: PixelDocument) =>
    Promise.all(doc.frames.map(async ({ id, durationMs }) => {
      const image = await renderFrame(doc, asset, id, PREVIEW_KINDS, true)
      const visibleDrawing = hasPixels(image)
      const blank = !visibleDrawing && !await effectCutHasDrawing(asset, doc, id)
      return { id, durationMs, preview: pngUrl(encodePng(image)), blank, visibleDrawing, ...effectCutMark(doc, id) }
    }))
  // 무대의 판 비교: 가장 최근 확정 판(지금 보이는 문서와 같으면 뺌).
  const latest = await new StageStore<PixelDocument>(asset, EFFECT_FRAMES_STAGE).latestVersion()
  const compare = latest && latest.document !== document && hashJson(latest.document) !== hashJson(document)
    ? { version: latest.version, frames: await cuts(latest.document), width: latest.document.width, height: latest.document.height } : null
  return { gameId: asset.meta.profile?.gameId, frames: await cuts(document), width: document.width, height: document.height, loop, placement, anchor, latest: compare }
}
