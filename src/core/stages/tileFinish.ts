import { readBaseMapFile } from '../kinds/tileBaseMap'
import { buildTerrainDetail } from '../kinds/terrainDetail'
import { pinnedAssetInputs, readAssetInputVersion } from './assetInputs'
import type { PixelDocument } from '../methods/pixel/document'
import type { TerrainDetailDraft } from '../../shared/terrainDetail'
import { skipPatterns } from '../../shared/checkSettings'
import { doorWall } from './doorRoom'
import { checkTrial, readCheckSettings } from '../checkSettings'
import { CheckSupersededError } from '../draftErrors'
import { framePng } from '../kinds/run'
import { CARRIED_REFERENCE_LAYERS } from '../kinds/tileFolder'
import { materialFinishOf, runTileMode, swatchLayerBlob, tilesetFinishOf, wallFinishOf, type TileRunOutput } from '../kinds/tileRun'
import { tileMortarCells } from '../kinds/tileProtection'
import { decodePng } from '../png'
import { documentHash } from '../stage'
import { CLEAN, PIXEL, TOUCH } from './character'
import { readTileRequest, type KindArtifacts } from './kinds'
import { pixelDocument, reference } from './pictures'
import { wallActorPng, wallFloor } from './wallRoom'
import { graphLock, readDraft, readPinned, saveStageArtifacts } from './state'
import { assertStageInputs, tileMaterialPictures, type PixelStageOptions, type PixelStageResult, type PreparedStageRun } from './runs'
import { isBoxWall, MATERIAL_FINISH_STAGE, tilesetTileSize, type TileKindSettings } from '../../shared/tileKinds'
import { quarterOutputs } from './quarterTileRun'
import { tilePackChecks, tilePackDraft } from './tilePackRun'
import { rigCheck } from './rigStages'
import { TILE_PACK_BASES } from '../../shared/tilePack'

async function tileCuts(prepared: PreparedStageRun, output: TileRunOutput, files: string[], width: number, height: number, palette: string[],
  material?: { settings: Extract<TileKindSettings, { kind: 'material' }>; firstMortar?: number[] }) {
  const doc = pixelDocument(width, height, palette)
  const mortar: Record<string, number[]> | undefined = material ? {} : undefined
  if (mortar) doc.tileMortar = mortar
  const layer = doc.layers[0]
  if (layer.kind !== 'pixel') throw new Error('타일을 넣을 몸 레이어가 없습니다.')
  doc.frames = await Promise.all(files.map(async (file, index) => {
    const bytes = output.pictures.get(file)
    if (!bytes) throw new Error('마무리 도구가 만든 타일 그림이 없습니다.')
    const image = decodePng(bytes)
    if (image.width !== width || image.height !== height) throw new Error('마무리 도구가 만든 타일 크기가 설정과 다릅니다.')
    const id = `f${index + 1}`
    if (material && mortar) {
      mortar[id] = (index === 0 ? material.firstMortar : undefined) ?? tileMortarCells(material.settings, image)
    }
    layer.cels[id] = { image: await prepared.asset.blobs.put(bytes, 'png'), x: 0, y: 0, z: 0 }
    return { id, durationMs: 100 }
  }))
  return doc
}

export async function runTileFinishing(prepared: PreparedStageRun, dir: string, options: PixelStageOptions): Promise<PixelStageResult> {
  const { asset, ctx } = prepared
  const settings = (await readTileRequest(asset))?.settings
  if (ctx.id === MATERIAL_FINISH_STAGE && settings?.kind === 'tileset' && prepared.task.kind === 'check' && prepared.baseDocument?.finish) {
    const document = prepared.baseDocument
    const { problems, notices } = document.finish?.kind === 'tileset'
      ? await quarterOutputs(prepared, dir, settings.tileset) : await tilePackDraft(prepared, dir)
    const checks = tilePackChecks(notices, document.frames[0].id)
    if (problems.length) checks.unshift(rigCheck('tileFinish', false, problems.join('\n'), 'block'))
    await saveChecks(prepared, options, { checks, proposals: [] })
    return { document, checks, proposals: [] }
  }
  const input = prepared.inputs.find(({ stageId }) => stageId === TOUCH)
  if (!settings || !input || !prepared.baseDocument) throw new Error('먼저 손질을 확정해 주세요.')
  const version = await readPinned(asset, input)
  const check = !!options.tileRepair || prepared.task.kind === 'check'
  let document = options.tileRepair ?? (check ? prepared.baseDocument : version.document)
  const source = settings.kind === 'wall' ? document : version.document
  const skip = skipPatterns(ctx.id, await readCheckSettings(asset), checkTrial())
  const toolOptions = { ...options, resourceRoot: prepared.resourceRoot, pythonPath: options.pythonPath ?? prepared.pythonPath, skip }
  let output: TileRunOutput
  let wallPieces: KindArtifacts['wallPieces']
  let floor: Awaited<ReturnType<typeof wallFloor>> | undefined
  if (settings.kind === 'material') {
    if (check && document.finish?.kind === 'material') {
      output = await runTileMode(asset, { mode: 'material-check', settings, document, finish: document.finish }, dir, toolOptions)
    } else {
      if (check) throw new Error('먼저 마무리를 실행해 변형을 만들어 주세요.')
      const clean = version.inputs.find(({ stageId }) => stageId === CLEAN)
      const pixel = clean && (await readPinned(asset, clean)).inputs.find(({ stageId }) => stageId === PIXEL)
      const original = pixel && (await readPinned(asset, pixel)).document
      if (CARRIED_REFERENCE_LAYERS.some(id => swatchLayerBlob(source, id)?.hash !== (original && swatchLayerBlob(original, id)?.hash))) {
        throw new Error('견본이 픽셀 판과 다릅니다. 픽셀 단계부터 다시 해 주세요.')
      }
      const variants = prepared.task.kind === 'stage' ? prepared.task.material?.variants : undefined
      if (variants !== undefined && (!Number.isSafeInteger(variants) || variants < 1 || variants >= settings.material.variants)) {
        throw new Error('찾은 변형 수를 골라 주세요.')
      }
      output = await runTileMode(asset, { mode: 'material-start', settings, document, variants }, dir, toolOptions)
      if (output.result.tiles?.length) {
        const size = settings.material.tileSize
        document = await tileCuts(prepared, output, output.result.tiles.map(({ file }) => file), size, size, source.palette,
          { settings, firstMortar: source.tileMortar?.[source.frames[0].id] })
        document.finish = materialFinishOf(output.result, document.frames.map(({ id }) => id))
        document.layers.push(...source.layers.filter((layer) => layer.kind === 'reference' && CARRIED_REFERENCE_LAYERS.some(id => id === layer.id)))
      }
    }
  } else if (settings.kind === 'tileset') {
    const pinned = await tileMaterialPictures(prepared)
    const materials = { upper: pinned.upper?.bytes, lower: pinned.lower?.bytes }
    if (check && document.finish?.kind === 'tileset') {
      const ref = document.layers.find((layer) => layer.id === 'island' && layer.kind === 'reference')
      const island = ref?.kind === 'reference' ? await asset.blobs.get(ref.image) : await framePng(asset, source)
      output = await runTileMode(asset, { mode: 'tileset-check', settings, document, finish: document.finish, island, materials }, dir, toolOptions)
    } else {
      if (check && !options.tileRepair) throw new Error('먼저 마무리를 실행해 타일을 만들어 주세요.')
      const { width, height } = tilesetTileSize(settings.tileset)
      const pins = (await pinnedAssetInputs(asset, prepared)).filter(({ slot }) => slot === 'upper' || slot === 'lower')
      const sources = (await Promise.all(pins.map(async (pin) => {
        const { source, version } = await readAssetInputVersion(asset.lib, pin)
        return { slot: pin.slot, source, doc: version.document as PixelDocument }
      // A material confirmed before finishes were recorded has no pack or decorations to bring.
      }))).filter(({ doc }) => doc.finish?.kind === 'material')
      const materialVariants: Partial<Record<'upper' | 'lower', Uint8Array[]>> = {}
      for (const { slot, source, doc } of sources) {
        if (slot !== 'upper' && slot !== 'lower') continue
        if (doc.finish?.kind !== 'material' || !doc.finish.terrainPack || doc.width !== width || doc.height !== height) continue
        materialVariants[slot] = await Promise.all(TILE_PACK_BASES.slice(1).map(({ id }) => framePng(source, doc, id)))
      }
      output = await runTileMode(asset, { mode: 'tileset-start', settings, document, materials, materialVariants }, dir, toolOptions)
      const sheet = output.result.sheet
      if (sheet) {
        const island = await framePng(asset, document)
        const { palette, tileContactsPrepared } = document
        const files = [...sheet.tiles, ...(sheet.lower ? [sheet.lower] : []), ...sheet.variants.upper, ...sheet.variants.lower]
        document = await tileCuts(prepared, output, files, width, height, palette)
        const ids = document.frames.map(({ id }) => id)
        const start = sheet.tiles.length + Number(!!sheet.lower)
        document.finish = tilesetFinishOf(output.result, {
          tiles: ids.slice(0, sheet.tiles.length), lower: sheet.lower ? ids[sheet.tiles.length] : null,
          variants: { upper: ids.slice(start, start + sheet.variants.upper.length), lower: ids.slice(start + sheet.variants.upper.length) }
        }, tileContactsPrepared)
        const detail: TerrainDetailDraft = {}
        for (const { slot: side, source, doc } of sources) {
          if (side !== 'upper' && side !== 'lower') continue
          const map = await readBaseMapFile(source, doc.frames.length)
          const pack = doc.finish?.kind === 'material' ? doc.finish.terrainPack : undefined
          const confirmed = map.confirmed && map.weights.reduce((sum, weight) => sum + weight, 0) === 100
          if (!pack && !confirmed) continue
          const manual = confirmed ? map.decos.flatMap(({ id, name, picture, terrain }) => terrain ? [{ id, name, picture, rule: terrain }] : []) : []
          const pictures = await Promise.all([...pack?.pictures ?? [], ...manual].map(async (part) => {
            const picture = await asset.blobs.put(await source.blobs.get(part.picture), 'png')
            return { ...part, picture: { hash: picture.hash, ext: 'png' as const } }
          }))
          detail[side] = { weights: confirmed ? map.weights : pack!.weights, pictures }
        }
        if (detail.upper || detail.lower) {
          await buildTerrainDetail(asset, detail, width, height, palette, {
            upper: sheet.variants.upper.length, lower: sheet.variants.lower.length
          })
          document.finish.terrainDetail = detail
        }
        document.layers.push(reference('island', '섬 그림', await asset.blobs.put(island, 'png'), false))
        output = await runTileMode(asset, { mode: 'tileset-check', settings, document, finish: document.finish, island, materials }, dir, toolOptions)
      }
    }
  } else if (settings.kind === 'door') {
    const wall = await doorWall(asset, prepared, settings)
    const actor = await wallActorPng(wall.source, wall.actor)
    output = await runTileMode(asset, { mode: 'door', settings, document: source, wall: wall.png, floor: wall.floor, actor }, dir, toolOptions)
    if (!check || options.tileRepair) document = { ...source, finish: { kind: 'door' } }
  } else {
    const actorPng = await wallActorPng(asset, settings.wall.actor)
    floor = await wallFloor(asset, settings)
    output = await runTileMode(asset, { mode: 'wall', settings, document: source, actor: actorPng, floor: floor?.png }, dir, toolOptions)
    if (!check || options.tileRepair) document = { ...source, finish: await wallFinishOf(asset, output) }
    else if (document.finish?.kind === 'wall' && output.result.wall) {
      wallPieces = (await wallFinishOf(asset, output)).pieces ?? undefined
    }
  }
  options.signal?.throwIfAborted()
  const { found } = output.result as typeof output.result & { found?: number }
  const kind: KindArtifacts = {
    suggestedCollision: null,
    review: await Promise.all(output.result.review.map(async ({ file, label }) => ({
      label, blob: await asset.blobs.put(output.pictures.get(file)!, 'png')
    }))),
    ...(typeof found === 'number' && { found }),
    ...(settings.kind === 'wall' && output.result.wall && { tileSourceHash: documentHash({ ...source, finish: undefined }) }),
    ...(wallPieces && { wallPieces }),
    ...(settings.kind === 'wall' && isBoxWall(settings.wall) && { wallFloor: floor?.judged ?? null })
  }
  const drift = kind.review[output.result.review.findIndex(({ file }) => file === 'join-drift.png')]
  const checks = output.checks.map((row) => ({ ...row, frameId: row.frameId === 'f1' ? document.frames[0].id : row.frameId,
    ...(row.id === 'tileJoinDrift' && drift ? { picture: drift.blob.hash } : {}) }))
  const keptDraft = !check && settings.kind === 'material' && typeof found === 'number' && !document.finish
  const result = { document, checks, proposals: [], kind, keptDraft, skipped: output.skipped }
  if (!options.tileRepair && (check || keptDraft)) await saveChecks(prepared, options, { checks, proposals: [], kind, skipped: output.skipped })
  return result
}

async function saveChecks(prepared: PreparedStageRun, options: PixelStageOptions, artifacts: Parameters<typeof saveStageArtifacts>[2]) {
  const { asset, ctx } = prepared
  await graphLock(asset, async () => {
    options.signal?.throwIfAborted()
    await assertStageInputs(prepared)
    const current = await readDraft(ctx)
    if (!current || documentHash(current.document) !== documentHash(prepared.baseDocument!)) {
      throw new CheckSupersededError('검사하는 동안 작업본이 바뀌었습니다. 다시 실행해 주세요.')
    }
    await saveStageArtifacts(ctx, current.document, artifacts)
  })
}
