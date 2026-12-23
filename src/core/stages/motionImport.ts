import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { PictureSet } from '../../shared/assetInputs'
import { isPortrait } from '../../shared/initialPose'
import { MOTION_PNG_DURATION_MS, motionImportDirection, motionPngGroups, motionPngName, type MotionImportPreview, type MotionImportRequest, type MotionImportSource, type MotionImportViewpoint } from '../../shared/motionImport'
import { motionFileNameBad } from '../../shared/motions'
import { DIRECTIONS, DIRECTIONS_STAGE, type Direction } from '../../shared/rig'
import { characterViewpoint } from '../../shared/mannequin'
import { SCENE_METHOD, SCENE_STAGES } from '../../shared/scene'
import type { InputVersionRef, StageTarget } from '../../shared/stages'
import { openAsset, saveAssetMeta, type AssetHandle } from '../asset'
import { opaqueBox } from '../effectPreview'
import { writeJsonAtomic } from '../fsx'
import { sha256 } from '../hash'
import { asArray, asRecord, asString } from '../../shared/json'
import { listAssetIds } from '../library'
import { parsePictureSet, PICTURE_SET_METHOD, PICTURE_SET_STAGE } from '../methods/pictureSet'
import { motionFrames } from '../methods/pixel'
import { PIXEL_SCHEMA_VERSION, type PixelDocument, type PixelLayer } from '../methods/pixel/document'
import { decodePng, encodePng, pixelAt, type Rgba } from '../png'
import { StageStore } from '../stage'
import { withStageLock } from '../stageLock'
import { assetOutput, readAssetInputVersion } from './assetInputs'
import { directionDefaults, stageAsset } from './character'
import { basisReference, motionStageId, settingsPath, type MotionSettings } from './motions'
import { pngUrl } from './pictures'
import { graphLock, versionRef } from './state'

type AssetTarget = Omit<StageTarget, 'stageId'>

async function pictureSet(asset: AssetHandle, stageId: string, document: unknown): Promise<PictureSet | null> {
  const output = await assetOutput(asset, stageId, document)
  return output.shape === 'picture-set' ? output.set : null
}

async function importViewpoint(asset: AssetHandle): Promise<MotionImportViewpoint> {
  const directions = (await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion())?.document.directions
  return directions ? { camera: directions.set, base: directions.base } : characterViewpoint(await directionDefaults(asset), asset.meta)
}

export async function motionImportSources(target: AssetTarget) {
  const asset = await stageAsset(target)
  const { lib } = asset
  const rows: MotionImportSource[] = []
  for (const id of await listAssetIds(lib)) {
    const source = await openAsset(lib, id)
    const stages = source.meta.method === SCENE_METHOD ? [SCENE_STAGES.motion, SCENE_STAGES.render]
      : source.meta.method === PICTURE_SET_METHOD ? [PICTURE_SET_STAGE] : []
    for (const stageId of stages) {
      const version = await new StageStore(source, stageId).latestVersion()
      if (!version) continue
      const set = await pictureSet(source, stageId, version.document).catch(() => null)
      if (!set || set.directions[0].frames.length < 2) continue
      const directions = await Promise.all(set.directions.map(async ({ id, frames }) => ({
        id, preview: await source.blobs.get(frames[0].blob).then(pngUrl, () => null)
      })))
      rows.push({ version: { assetId: id, stageId, version: version.version, hash: version.documentHash }, name: source.meta.name, cuts: set.directions[0].frames.length, directions })
      break
    }
  }
  return { viewpoint: await importViewpoint(asset), sources: rows }
}

export async function motionImportPreview(target: AssetTarget, input: InputVersionRef): Promise<MotionImportPreview | null> {
  const asset = await stageAsset(target)
  const viewpoint = await importViewpoint(asset)
  const { source, version } = await readAssetInputVersion(asset.lib, input)
  const set = await pictureSet(source, version.stageId, version.document)
  const base = viewpoint.camera === 'side' ? 'e' : viewpoint.base
  const row = set?.directions.find(({ id }) => id === base || id === 'single')
  if (!set || !row) return null
  return { loop: set.loop, frames: await Promise.all(row.frames.map(async ({ blob, durationMs }) => ({
    preview: await source.blobs.get(blob).then(pngUrl, () => null), durationMs
  }))) }
}

function readImage(bytes: Uint8Array, name: string): Rgba {
  try {
    return decodePng(bytes)
  } catch {
    throw new Error(`「${name}」 PNG를 읽을 수 없습니다.`)
  }
}

function pngSet(files: Extract<MotionImportRequest, { files: unknown }>, viewpoint: MotionImportViewpoint) {
  const pngs = new Map<string, Uint8Array>()
  let manifest: Record<string, unknown> | undefined
  for (const { name, bytes } of files.files) {
    if (name === 'set.json' && !manifest) {
      manifest = asRecord(JSON.parse(Buffer.from(bytes).toString('utf8')), 'set.json')
      continue
    }
    if (!/\.png$/i.test(name) || pngs.has(name)) throw new Error(`「${name}」 파일의 이름이나 형식을 확인해 주세요.`)
    pngs.set(name, new Uint8Array(bytes))
  }
  if (pngs.size < 2) throw new Error('PNG를 두 장 이상 놓아 주세요.')
  const names = [...pngs.keys()]
  const grouped = motionPngGroups(names)
  const loose = grouped?.directions ?? [{ id: 'single', names }]
  if (!manifest) {
    for (const row of loose.filter(row => motionImportDirection(row.id, viewpoint))) {
      const numbered = row.names.map(name => /^(.*?)(\d+)\.png$/i.exec(name))
      const stem = numbered[0]?.[1]
      if (stem === undefined || !numbered.every(match => match?.[1] === stem && Number.isSafeInteger(Number(match[2])))) continue
      const numbers = numbered.map(match => Number(match![2])).sort((a, b) => a - b)
      if (numbers.some((n, i) => i > 0 && n !== numbers[i - 1] + 1)) throw new Error('파일 번호가 겹치거나 빠진 컷이 있습니다.')
    }
  }
  const directions = manifest ? asArray(manifest.directions, '방향').map(value => {
    const row = asRecord(value, '방향')
    const id = asString(row.id, '방향 이름')
    if (id !== 'single' && !DIRECTIONS.some(direction => direction === id)) throw new Error(`「${id}」 방향 이름을 확인해 주세요.`)
    const frames = asArray(row.frames, '컷').map(value => {
      const frame = asRecord(value, '컷')
      return { file: asString(frame.file, '컷 파일'), durationMs: frame.durationMs, takenAtMs: frame.takenAtMs ?? null }
    })
    if (files.reordered) frames.sort((a, b) => names.indexOf(a.file) - names.indexOf(b.file))
    return { id, frames }
  }) : loose.map(({ id, names }) => ({ id, frames: names.map(file => ({ file, durationMs: MOTION_PNG_DURATION_MS, takenAtMs: null })) }))
  if (manifest) {
    const used = new Set(directions.flatMap(row => row.frames.map(frame => frame.file)))
    if (names.some(name => !used.has(name))) throw new Error('set.json에 없는 PNG가 있습니다.')
  }
  const included = directions.filter(row => motionImportDirection(row.id, viewpoint))
  if (!included.length) throw new Error('이 캐릭터의 시점에서 쓰는 방향이 없습니다.')
  const single = viewpoint.camera === 'side' || included.every(row => row.id === 'single')
  const images = new Map<string, Rgba>()
  let canvas: { width: number; height: number } | undefined
  const selected = included.map(({ id, frames }) => ({
    id: single ? 'single' : id,
    frames: frames.map(({ file, durationMs, takenAtMs }) => {
      const bytes = pngs.get(file)
      if (!bytes) throw new Error(`「${file}」 컷 PNG가 빠졌습니다.`)
      const { width, height, data } = readImage(bytes, file)
      canvas ??= { width, height }
      if (width !== canvas.width || height !== canvas.height) throw new Error(`「${file}」의 캔버스 크기가 다릅니다.`)
      const hash = sha256(bytes)
      images.set(hash, { width, height, data })
      return { blob: { hash, ext: 'png' }, durationMs, takenAtMs }
    })
  }))
  if (!canvas) throw new Error('PNG 컷이 빠졌습니다.')
  if (selected.some(row => row.frames.length < 2)) throw new Error('사용할 방향마다 PNG를 두 장 이상 놓아 주세요.')
  const set = parsePictureSet({ schemaVersion: 1, anchor: null, loop: true, canvas, ...manifest,
    baseDirection: single ? 'single' : viewpoint.base, view: single ? null : viewpoint.camera,
    directions: selected })
  if (set.canvas.width !== canvas.width || set.canvas.height !== canvas.height) throw new Error('set.json의 캔버스와 PNG 크기가 다릅니다.')
  return { set, images, name: motionPngName(names) }
}

async function readImport(asset: AssetHandle, request: MotionImportRequest, viewpoint: MotionImportViewpoint) {
  if ('files' in request) return pngSet(request, viewpoint)
  const { source, version } = await readAssetInputVersion(asset.lib, request.scene)
  const original = await pictureSet(source, version.stageId, version.document)
  if (!original || original.directions[0].frames.length < 2) throw new Error('두 컷 이상인 렌더나 그림 세트를 골라 주세요.')
  const included = original.directions.filter(row => motionImportDirection(row.id, viewpoint))
  if (!included.length) throw new Error('이 캐릭터의 시점에서 쓰는 방향이 없습니다.')
  const single = viewpoint.camera === 'side' || included.every(row => row.id === 'single')
  const set = parsePictureSet({ ...original, baseDirection: single ? 'single' : viewpoint.base,
    view: single ? null : viewpoint.camera, directions: single ? included.map(row => ({ ...row, id: 'single' })) : included })
  const images = new Map<string, Rgba>()
  for (const { id, frames } of set.directions) {
    for (const [index, { blob }] of frames.entries()) {
      const label = `${id} ${index + 1}번째 컷`
      const bytes = await source.blobs.get(blob).catch(() => { throw new Error(`${label}의 PNG가 빠졌습니다.`) })
      images.set(blob.hash, readImage(bytes, label))
    }
  }
  return { set, images, name: source.meta.name.normalize('NFC') }
}

export async function importMotion(target: AssetTarget, request: MotionImportRequest): Promise<string> {
  const first = await stageAsset(target)
  if (first.meta.kind !== 'character' || first.meta.method !== 'pixel' || isPortrait(first.meta.composition)) {
    throw new Error('픽셀 캐릭터에서 동작을 가져와 주세요.')
  }
  const viewpoint = await importViewpoint(first)
  const { set, images, name: sourceName } = await readImport(first, request, viewpoint)
  const name = request.name?.trim().normalize('NFC') ?? sourceName
  const { width, height } = set.canvas
  const palette = new Set<string>()
  let floor = 0
  for (const { id, frames } of set.directions) {
    for (const [index, { blob }] of frames.entries()) {
      const image = images.get(blob.hash)!
      const label = `${id} ${index + 1}번째 컷`
      if (image.width !== width || image.height !== height) throw new Error(`${label}의 캔버스 크기가 다릅니다.`)
      if (!request.smooth) {
        for (let i = 3; i < image.data.length; i += 4) image.data[i] = image.data[i] >= 128 ? 255 : 0
      }
      const box = opaqueBox(image)
      if (!box) throw new Error(`${label} 그림이 비어 있습니다.`)
      floor = Math.max(floor, box.bottom)
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const color = pixelAt(image, x, y)
          if (color) palette.add(color.slice(0, 7))
        }
      }
    }
  }
  const anchor = set.anchor ?? { x: Math.floor(width / 2), y: floor }
  return graphLock(first, () => withStageLock(join(first.dir, '.export-lock'), async () => {
    const asset = await stageAsset(target)
    const basis = await basisReference(asset)
    if (!basis) throw new Error('픽셀 손질을 먼저 확정해 주세요.')
    const currentViewpoint = await importViewpoint(asset)
    if (currentViewpoint.camera !== viewpoint.camera || currentViewpoint.base !== viewpoint.base) {
      throw new Error('캐릭터의 방향이 바뀌었습니다. 가져오기 창을 다시 열어 주세요.')
    }
    const base = set.baseDirection
    const names = new Set([...Object.keys(asset.meta.motions), ...motionFrames(basis.document).map(row => row.name)].map(value => value.normalize('NFC').toLowerCase()))
    const prepared = []
    // The game aligns each motion to the base sheet's horizontal center, widened by whole cells.
    const delta = Math.floor(basis.document.width / 2) + Math.floor((width - basis.document.width) / 2) - anchor.x
    const left = Math.max(0, 2 * delta)
    const canvasWidth = width + 2 * Math.abs(delta)
    for (const row of set.directions) {
      const dir = row.id === base ? undefined : row.id as Direction
      const motionName = dir ? `${name}-${dir}` : name
      if (motionFileNameBad(motionName) || /^기준그림-/u.test(motionName)) {
        throw new Error(`「${motionName}」 이름을 쓸 수 없습니다. 동작 이름을 바꿔 주세요.`)
      }
      if (names.has(motionName.toLowerCase())) {
        throw new Error(`「${motionName}」 동작이 이미 있습니다. 동작 이름을 바꿔 주세요.`)
      }
      names.add(motionName.toLowerCase())
      prepared.push({ row, dir, motionName, source: versionRef(asset, basis) })
    }
    const created: StageStore<PixelDocument>[] = []
    let baseStage = ''
    try {
      for (const { row, dir, motionName, source } of prepared) {
        const layer: PixelLayer = { id: 'picture', kind: 'pixel', name: '가져온 그림', visible: true, cels: {} }
        const frames = []
        for (const [index, { blob, durationMs }] of row.frames.entries()) {
          const id = `f${index + 1}`
          const image = await asset.blobs.put(encodePng(images.get(blob.hash)!), 'png')
          frames.push({ id, durationMs })
          layer.cels[id] = { image, x: left, y: 0, z: 0 }
        }
        const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: canvasWidth, height,
          palette: [...palette], frames, tags: [], layers: [layer] }
        const settings: MotionSettings = {
          request: { name: motionName, description: '', frameCount: frames.length, loop: set.loop },
          plan: { kind: 'draw', rows: frames.map(({ durationMs }) => ({ pose: '', durationMs, x: 0, y: 0 })) },
          source, ...(dir && { dir, of: name }), imported: {
            smooth: request.smooth, anchor: { x: anchor.x + left, y: anchor.y },
            ...(set.view && set.view !== 'side' && base !== 'single' && { directions: { set: set.view, base } })
          }
        }
        const id = randomUUID()
        const stage = new StageStore<PixelDocument>(asset, motionStageId(id))
        created.push(stage)
        await writeJsonAtomic(settingsPath(stage), settings)
        const inputs = [source, ...('scene' in request ? [request.scene] : [])]
        await stage.createDraft(doc, 'human', { inputs, startedFrom: null })
        await stage.commitVersion('human', inputs)
        asset.meta.motions[motionName] = id
        if (!dir) baseStage = stage.stageId
      }
      await saveAssetMeta(asset)
    } catch (error) {
      await Promise.all(created.map(stage => rm(stage.dir, { recursive: true, force: true })))
      throw error
    }
    return baseStage
  }))
}
