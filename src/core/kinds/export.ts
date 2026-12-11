import {
  ITEM_FINISH_STAGE, KIND_BUNDLE_FILES, WEAPON_POSES, WEAPON_POSE_ANGLES,
  type EffectJson, type ItemJson, type KindAssetJson, type KindExportFields, type M6aKind, type PropJson
} from '../../shared/kinds'
import type { CellPoint } from '../../shared/stages'
import { openAsset, type AssetHandle } from '../asset'
import { bakeLayeredEffectAsset, bakeLayeredProp } from '../layeredBake'
import type { MethodExport } from '../method'
import type { PixelDocument } from '../methods/pixel/document'
import { BODY_KINDS, PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, decodePng, encodePng, paste, type Rgba } from '../png'
import { finishImage } from '../methods/pixel/finishImage'
import { StageStore, type VersionFile } from '../stage'
import { join } from 'node:path'
import { exportTileFiles } from './tileExport'
import { isTileKind } from './tileStages'
import type { TileKindEntry } from './tileRegistry'
import { readKindRequest, readTileRequest } from '../stages/kinds'
import { checkEffect, insidePoint } from './effectChecks'
import { isM6aKind, KIND_STAGES, type KindEntry } from './registry'

type Files = MethodExport['files']

const xy = ({ x, y }: CellPoint): [number, number] => [x, y]
const json = (path: string, value: object) => ({ path, bytes: Buffer.from(`${JSON.stringify(value, null, 2)}\n`) })

/**
 * The bundle spec's production palette has 2–256 colours. Props, items not held and one-cut effects may go without
 * one (「자유 색」, `mayOmitPalette`), so a picture of one colour still imports. Held items and multi-cut effects require one.
 */
function bundle(doc: PixelDocument, kind: M6aKind, files: Files, exportFields: KindExportFields = {}, mayOmitPalette = false) {
  if (!mayOmitPalette && doc.palette.length < 2) {
    throw new Error('그림에 쓴 색이 한 가지라 게임이 이 묶음을 받지 않습니다. 색을 하나 더 써서 다시 확정한 뒤 보내 주세요.')
  }
  const omit = mayOmitPalette && (doc.palette.length < 2 || doc.palette.length > 256)
  const assetJson: KindAssetJson = { version: 1, kind, ...(!omit && { palette: { file: null, colors: doc.palette } }) }
  return { files, assetJson: { ...assetJson }, motions: [], rig: { body: null, weaponPart: false, hasPartRig: false }, exportFields }
}

/** One cut as it goes to the game: finished with the asset's 「마무리」 (M14b), the document left as drawn. */
async function picture(asset: AssetHandle, doc: PixelDocument, frameId = doc.frames[0].id) {
  const image = await renderFrame(doc, { blobs: asset.blobs }, frameId, doc.finish?.kind === 'effect' ? PREVIEW_KINDS : BODY_KINDS, true)
  return finishImage(image, doc.palette, asset.meta.finish) as Rgba
}

function opaque(image: Rgba, point: CellPoint): boolean {
  return insidePoint(point, image.width, image.height) && image.data[(point.y * image.width + point.x) * 4 + 3] === 255
}

const exportItem: KindEntry['exportFiles'] = async (asset, version) => {
  const request = await readKindRequest(asset)
  if (request?.settings.kind !== 'item') throw new Error('아이템 제작 설정을 읽을 수 없습니다.')
  const { size, madeFor, held } = request.settings.item
  let iconVersion: VersionFile<PixelDocument> = version
  if (madeFor) {
    const pin = version.inputs.find(({ assetId, stageId }) => assetId === asset.meta.assetId && stageId === ITEM_FINISH_STAGE)
    if (!pin) throw new Error('자세가 사용한 마무리 판을 찾을 수 없습니다.')
    const latest = await new StageStore<PixelDocument>(asset, ITEM_FINISH_STAGE).latestVersion()
    if (!latest || latest.version !== pin.version || latest.documentHash !== pin.hash) {
      throw new Error(`자세가 마무리 v${pin.version}에서 만들어졌습니다. 자세를 다시 확정한 뒤 보내 주세요.`)
    }
    iconVersion = latest
  }
  const names = KIND_BUNDLE_FILES.item
  const icon = await picture(asset, iconVersion.document)
  const iconFinish = iconVersion.document.finish
  if (icon.width !== size || icon.height !== size || iconFinish?.kind !== 'item' ||
    (held ? !iconFinish.grip || !opaque(icon, iconFinish.grip) : iconFinish.grip !== null)) {
    throw new Error('마무리의 아이콘 크기와 잡는 점을 확인해 주세요.')
  }
  const item: ItemJson = { size, grip: iconFinish.grip ? xy(iconFinish.grip) : null }
  const files: Files = [{ path: names.picture, bytes: encodePng(icon) }]
  const exportFields: KindExportFields = {}
  if (madeFor) {
    const { document: doc } = version
    const finish = doc.finish
    if (finish?.kind !== 'poses' || doc.width !== size || doc.height !== size || doc.frames.length !== WEAPON_POSES.length) {
      throw new Error('자세 문서의 크기와 자세 수를 확인해 주세요.')
    }
    const sheet = blankImage(size * WEAPON_POSES.length, size)
    const seen = new Set<string>()
    const poses = {} as NonNullable<ItemJson['poseSet']>['poses']
    for (const [cell, pose] of WEAPON_POSES.entries()) {
      const { frameId, grip, tip } = finish.poses[pose]
      if (!grip || !tip || (grip.x === tip.x && grip.y === tip.y) || seen.has(frameId) || !doc.frames.some(({ id }) => id === frameId)) {
        throw new Error(`자세에서 ${pose}의 컷과 두 점을 확인해 주세요.`)
      }
      const image = await picture(asset, doc, frameId)
      if (!opaque(image, grip) || !opaque(image, tip)) throw new Error(`자세에서 ${pose}의 두 점을 그림 위에 놓아 주세요.`)
      seen.add(frameId)
      paste(sheet, image, cell * size, 0)
      poses[pose] = { cell, grip: xy(grip), tip: xy(tip), angle: WEAPON_POSE_ANGLES[pose] }
    }
    const holder = await openAsset(asset.lib, madeFor)
    if (holder.meta.kind !== 'character') throw new Error('이 아이템을 쥘 캐릭터를 찾을 수 없습니다.')
    exportFields.madeFor = { assetId: holder.meta.assetId, name: holder.meta.name }
    item.poseSet = { version: 1, sheet: names.poses, poses }
    files.push({ path: names.poses, bytes: encodePng(sheet) })
  }
  files.push(json(names.json, item))
  return bundle(iconVersion.document, 'item', files, exportFields, item.grip === null && !item.poseSet)
}

async function exportProp(asset: AssetHandle, { document: doc }: VersionFile<PixelDocument>, gameId?: string | null) {
  const request = await readKindRequest(asset)
  if (request?.settings.kind !== 'prop') throw new Error('소품 제작 설정을 읽을 수 없습니다.')
  const finish = doc.finish
  if (finish?.kind !== 'prop') throw new Error('마무리의 소품 기준점과 영역을 확인해 주세요.')
  const { prop } = request.settings
  const value: PropJson = {
    footprint: [prop.footprint.cols, prop.footprint.rows],
    tileSize: prop.tileSize,
    anchor: xy(finish.anchor),
    collision: finish.collision,
    ...(finish.light && { light: { ...finish.light, at: xy(finish.light.at) } }),
    ...(prop.exitFrame && { exitFrame: true })
  }
  const names = KIND_BUNDLE_FILES.prop
  if (request.layered) {
    if (prop.exitFrame) throw new Error('문틀 소품은 레이어로 만들 수 없습니다.')
    const baked = await bakeLayeredProp(asset, doc, gameId)
    if (baked.issues.length) throw new Error(baked.issues.join(' · '))
    return bundle({ ...doc, palette: baked.colors }, 'prop', [
      { path: names.picture, bytes: baked.picture }, json(names.json, { ...value, layers: 1 }),
      json('layers/layers.json', baked.manifest), ...baked.files
    ])
  }
  return bundle(doc, 'prop', [{ path: names.picture, bytes: encodePng(await picture(asset, doc)) }, json(names.json, value)], {}, true)
}

/** M38 5-1: `asset.json` (palette required), `effect.json` v2 and one `layers/<id>.png` per sheet layer; no `sheet.png`. */
async function exportLayeredEffect(asset: AssetHandle, doc: PixelDocument, gameId?: string | null) {
  const baked = await bakeLayeredEffectAsset(asset, doc, gameId)
  if (baked.issues.length) throw new Error(baked.issues.join(' · '))
  // 4-12: with no palette (check game and asset), the bundle's production palette is the colours the sheets and value
  // layers really use, as game-workbench needs one for a layered effect.
  // A palette needs 2 colours: a one-colour effect (the 마법진 template's light) gets an unused black or white beside it.
  const drawn = baked.colors.length ? baked.colors : drawnColors(baked.files, baked.effect)
  const palette = drawn.length === 1 ? [...drawn, drawn[0] === '#000000' ? '#ffffff' : '#000000'].sort() : drawn
  if (!baked.colors.length && (palette.length < 2 || palette.length > 256)) {
    throw new Error(`팔레트 없이 그린 색이 ${palette.length}가지라 게임이 이 묶음을 받지 않습니다. ${palette.length < 2 ? '그림이나 값을 넣어' : '색을 256가지 아래로 줄여'} 다시 확정하거나 팔레트가 있는 게임을 고르세요.`)
  }
  return bundle({ ...doc, palette }, 'effect', [json(KIND_BUNDLE_FILES.effect.json, baked.effect), ...baked.files])
}

/** Every opaque colour of the baked PNGs and every `#rrggbb` the effect's value layers name, lower case, sorted. */
function drawnColors(files: { path: string; bytes: Buffer }[], effect: object): string[] {
  const seen = new Set<string>()
  const hex = (n: number) => n.toString(16).padStart(2, '0')
  for (const { path, bytes } of files) {
    if (!path.endsWith('.png')) continue
    const { data } = decodePng(bytes)
    for (let i = 0; i < data.length; i += 4) if (data[i + 3]) seen.add(`#${hex(data[i])}${hex(data[i + 1])}${hex(data[i + 2])}`)
  }
  const walk = (value: unknown): void => {
    if (typeof value === 'string') { if (/^#[0-9a-f]{6}$/i.test(value)) seen.add(value.toLowerCase()) }
    else if (Array.isArray(value)) value.forEach(walk)
    else if (value && typeof value === 'object') Object.values(value).forEach(walk)
  }
  walk(effect)
  return [...seen].sort()
}

async function exportEffect(asset: AssetHandle, { document: doc }: VersionFile<PixelDocument>, gameId?: string | null) {
  if ((await readKindRequest(asset))?.layered) return exportLayeredEffect(asset, doc, gameId)
  const finish = doc.finish
  if (finish?.kind !== 'effect') throw new Error('마무리의 이펙트 기준점과 반복 설정을 확인해 주세요.')
  const failed = (await checkEffect(doc, { blobs: asset.blobs }, finish)).find((row) => !row.ok)
  if (failed) throw new Error(failed.text)
  const names = KIND_BUNDLE_FILES.effect
  const { width, height, frames } = doc
  const sheet = blankImage(width * frames.length, height)
  for (const [i, frame] of frames.entries()) paste(sheet, await picture(asset, doc, frame.id), i * width, 0)
  const value: EffectJson = {
    sheet: {
      file: names.sheet, frameWidth: width, frameHeight: height, frameCount: frames.length,
      durations: frames.map(({ durationMs }) => durationMs), loop: finish.loop, anchor: finish.anchor
    }
  }
  return bundle(doc, 'effect', [{ path: names.sheet, bytes: encodePng(sheet) }, json(names.json, value)], {}, frames.length === 1)
}

const KIND_EXPORTS: Readonly<Record<M6aKind, KindEntry>> = {
  item: { ...KIND_STAGES.item, exportFiles: exportItem },
  prop: { ...KIND_STAGES.prop, exportFiles: exportProp },
  effect: { ...KIND_STAGES.effect, exportFiles: (asset, version) => exportEffect(asset, version) }
}

function tileExporter(options: { resourceRoot?: string; pythonPath?: string }): TileKindEntry['exportFiles'] {
  return async (asset, version) => {
    const request = await readTileRequest(asset)
    if (!request) throw new Error('타일 제작 설정을 읽을 수 없습니다.')
    const finish = version.document.finish
    if (finish?.kind !== request.settings.kind) throw new Error('마무리를 다시 실행하고 확정해 주세요.')
    return exportTileFiles(asset, version, request.settings, finish, {
      resourceRoot: options.resourceRoot ?? process.cwd(), pythonPath: options.pythonPath, workRoot: join(asset.dir, 'work')
    })
  }
}

export function kindExporter(asset: AssetHandle, options: { resourceRoot?: string; pythonPath?: string; exportGameId?: string | null } = {}): KindEntry['exportFiles'] | TileKindEntry['exportFiles'] | null {
  if (asset.meta.method === 'pixel' && isTileKind(asset.meta.kind)) return tileExporter(options)
  if (asset.meta.method === 'pixel' && asset.meta.kind === 'prop') return (asset, version) => exportProp(asset, version, options.exportGameId)
  if (asset.meta.method === 'pixel' && asset.meta.kind === 'effect') return (asset, version) => exportEffect(asset, version, options.exportGameId)
  return asset.meta.method === 'pixel' && isM6aKind(asset.meta.kind) ? KIND_EXPORTS[asset.meta.kind].exportFiles : null
}
