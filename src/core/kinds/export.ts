import { SendCheckError } from '../sendCheckError'
import {
  ITEM_FINISH_STAGE, KIND_BUNDLE_FILES, PROP_FINISH_STAGE, PROP_STATES, PROP_STATES_STAGE, WEAPON_POSES, WEAPON_POSE_ANGLES, topExitFrameProblem,
  type EffectJson, type ItemJson, type KindAssetJson, type KindExportFields, type M6aKind, type PropJson
} from '../../shared/kinds'
import type { CellPoint } from '../../shared/stages'
import { openAsset, type AssetHandle } from '../asset'
import { bakeLayeredEffectAsset, bakeLayeredProp } from '../layeredBake'
import type { MethodExport } from '../method'
import type { PixelDocument } from '../methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../methods/pixel/render'
import { blankImage, encodePng, paste, type Rgba } from '../png'
import { finishedKindPicture } from '../stages/pictures'
import { StageStore, type VersionFile } from '../stage'
import { join } from 'node:path'
import { usedColors } from './firstDraw'
import { exportTileFiles } from './tileExport'
import { isTileKind } from './tileStages'
import type { TileKindEntry } from './tileRegistry'
import { readKindRequest, readTileRequest } from '../stages/kinds'
import { propGamePalette, propStatesStale, withPainted } from '../stages/propStates'
import { checkEffect, insidePoint } from './effectChecks'
import { propExitFields, propFinishBeforeCanvasChange } from './propCanvas'
import type { KindEntry } from './registry'
import { confirmedItemAnimation } from './itemAnimation'
import { propAnimationOf, propAnimationSheet } from './propAnimation'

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
      throw new Error(`자세가 마무리 ${pin.version}판에서 만들어졌습니다. 자세를 다시 확정한 뒤 보내 주세요.`)
    }
    iconVersion = latest
  }
  const names = KIND_BUNDLE_FILES.item
  const icon = await finishedKindPicture(asset, iconVersion.document)
  const iconFinish = iconVersion.document.finish
  if (icon.width !== size || icon.height !== size || iconFinish?.kind !== 'item' ||
    (held ? !iconFinish.grip || !opaque(icon, iconFinish.grip) : iconFinish.grip !== null)) {
    throw new Error('마무리의 아이콘 크기와 잡는 점을 확인해 주세요.')
  }
  const item: ItemJson = { size, grip: iconFinish.grip ? xy(iconFinish.grip) : null, ...(held && iconFinish.hold && { hold: iconFinish.hold }) }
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
      const image = await finishedKindPicture(asset, doc, frameId)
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
  const itemAnimation = await confirmedItemAnimation(asset, iconVersion)
  const animation = itemAnimation?.document
  let palette = iconVersion.document.palette
  if (animation) {
    if (animation.width !== size || animation.height !== size || animation.frames.length < 2 || animation.itemAnimationLoop === undefined) {
      throw new Error('배치 애니메이션의 크기, 컷 수와 반복 설정을 확인해 주세요.')
    }
    const sheet = blankImage(size * animation.frames.length, size)
    for (const [i, frame] of animation.frames.entries()) {
      paste(sheet, await renderFrame(animation, { blobs: asset.blobs }, frame.id, PREVIEW_KINDS, true), i * size, 0, undefined, true)
    }
    item.animation = { sheet: names.animation, frameCount: animation.frames.length,
      durations: animation.frames.map(({ durationMs }) => durationMs), loop: animation.itemAnimationLoop }
    files.push({ path: names.animation, bytes: encodePng(sheet) })
    palette = [...new Set([...palette, ...animation.palette])]
    if (palette.length > 256 && item.grip) throw new Error('잡는 아이템의 아이콘과 배치 애니메이션 팔레트는 256색까지 보낼 수 있습니다.')
  }
  files.push(json(names.json, item))
  return { ...bundle({ ...iconVersion.document, palette }, 'item', files, exportFields, item.grip === null && !item.poseSet),
    ...(itemAnimation && { itemAnimation }) }
}

/** W160: the confirmed 05 the state pictures were made from, and each of them as `states/<state>.png`. */
async function exportPropStates(asset: AssetHandle, version: VersionFile<PixelDocument>) {
  const stale = await propStatesStale(asset, version)
  if (stale) throw new Error(stale)
  const finish = await new StageStore<PixelDocument>(asset, PROP_FINISH_STAGE).latestVersion()
  const { document: doc } = version
  if (!finish || doc.finish?.kind !== 'states' || doc.width !== finish.document.width || doc.height !== finish.document.height) {
    throw new Error('상태 그림의 크기와 컷을 확인해 주세요.')
  }
  const states: NonNullable<PropJson['states']> = {}
  const files: Files = []
  const painted = new Set<string>()
  for (const state of PROP_STATES) {
    const frameId = doc.finish.states[state]
    if (!frameId) continue
    const path = `states/${state}.png`
    states[state] = { file: path }
    const picture = await finishedKindPicture(asset, doc, frameId)
    for (const color of usedColors(picture)) painted.add(color)
    files.push({ path, bytes: encodePng(picture) })
  }
  return { finish, states, files, palette: withPainted(finish.document.palette, doc.palette, painted) }
}

async function exportProp(asset: AssetHandle, sent: VersionFile<PixelDocument>, gameId?: string | null) {
  const more = sent.stageId === PROP_STATES_STAGE ? await exportPropStates(asset, sent) : null
  const source = more?.finish ?? sent
  const { inputs } = source
  const doc = more ? { ...source.document, palette: more.palette } : source.document
  if (more && doc.palette.length > 256) throw new Error('마무리와 상태의 색을 합치면 256색을 넘습니다. 색을 줄인 뒤 보내 주세요.')
  const request = await readKindRequest(asset)
  if (request?.settings.kind !== 'prop') throw new Error('소품 제작 설정을 읽을 수 없습니다.')
  const extra = more && doc.palette.filter(color => !source.document.palette.includes(color))
  const allowed = extra?.length ? await propGamePalette(asset, request, gameId ?? undefined) : null
  if (allowed?.length && extra?.some(color => !allowed.some(c => c.toLowerCase() === color.toLowerCase()))) {
    throw new Error('상태에서 더한 색이 현재 게임 팔레트에 없습니다. 상태 그림과 게임 팔레트를 확인해 주세요.')
  }
  if (propFinishBeforeCanvasChange(request, inputs)) throw new Error('그림판 크기를 바꾼 뒤 마무리를 아직 확정하지 않았습니다. 마무리를 확정한 뒤 보내 주세요.')
  const finish = doc.finish
  if (finish?.kind !== 'prop') throw new Error('마무리의 소품 기준점과 영역을 확인해 주세요.')
  const { prop } = request.settings
  const doorProblem = topExitFrameProblem(prop, doc, xy(finish.anchor))
  if (doorProblem) throw new Error(doorProblem)
  const value: PropJson = {
    footprint: [prop.footprint.cols, prop.footprint.rows],
    tileSize: prop.tileSize,
    anchor: xy(finish.anchor),
    collision: finish.collision,
    ...(finish.light && { light: { ...finish.light, at: xy(finish.light.at) } }),
    ...propExitFields(prop),
    ...(more && { states: more.states })
  }
  const names = KIND_BUNDLE_FILES.prop
  if (more && (request.layered || prop.exitFrame)) throw new Error('문틀과 레이어 소품에는 상태 그림을 만들지 않습니다.')
  if (request.layered) {
    if (prop.exitFrame) throw new Error('문틀 소품은 레이어로 만들 수 없습니다.')
    const baked = await bakeLayeredProp(asset, doc, gameId, false, true)
    if (baked.issues.length) throw new SendCheckError(baked.issues.join(' · '), baked.failure)
    return bundle({ ...doc, palette: baked.colors }, 'prop', [
      { path: names.picture, bytes: baked.picture }, json(names.json, { ...value, layers: 1 }),
      json('layers/layers.json', baked.manifest), ...baked.files
    ])
  }
  const files: Files = [{ path: names.picture, bytes: encodePng(await finishedKindPicture(asset, doc)) }]
  const animation = prop.exitFrame ? null : await propAnimationOf(asset, source)
  if (!animation) return bundle(doc, 'prop', [...files, json(names.json, value), ...more?.files ?? []], {}, true)
  if (animation.stale) throw new Error('마무리 그림이 성공 연출을 만든 뒤에 바뀌었습니다. 성공 연출을 열어 다시 확정한 뒤 보내 주세요.')
  const { document: cuts, stageId, version, documentHash } = animation.version
  files.push({ path: names.animation, bytes: encodePng(await propAnimationSheet(asset, animation.version, doc)) })
  value.animation = { sheet: names.animation, frameCount: cuts.frames.length, durations: cuts.frames.map(({ durationMs }) => durationMs), loop: false }
  const palette = [...new Set([...doc.palette, ...cuts.palette])]
  if (more && palette.length > 256) throw new Error('마무리, 상태와 성공 연출의 색을 합치면 256색을 넘습니다. 색을 줄인 뒤 보내 주세요.')
  return { ...bundle({ ...doc, palette }, 'prop', [...files, json(names.json, value), ...more?.files ?? []], {}, true),
    itemAnimation: { stageId, version, documentHash } }
}

/** M38 5-1: `asset.json` (palette required), `effect.json` v2 and one `layers/<id>.png` per sheet layer; no `sheet.png`. */
async function exportLayeredEffect(asset: AssetHandle, doc: PixelDocument, gameId?: string | null) {
  const baked = await bakeLayeredEffectAsset(asset, doc, gameId, false, true)
  if (baked.issues.length) throw new SendCheckError(baked.issues.join(' · '), baked.failure)
  // 4-12: with no palette the bake names the colours really drawn, and its issues stopped a count game-workbench refuses.
  return bundle({ ...doc, palette: baked.palette }, 'effect', [json(KIND_BUNDLE_FILES.effect.json, baked.effect), ...baked.files])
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
  for (const [i, frame] of frames.entries()) paste(sheet, await finishedKindPicture(asset, doc, frame.id), i * width, 0)
  const value: EffectJson = {
    sheet: {
      file: names.sheet, frameWidth: width, frameHeight: height, frameCount: frames.length,
      durations: frames.map(({ durationMs }) => durationMs), loop: finish.loop, anchor: finish.anchor
    }
  }
  return bundle(doc, 'effect', [{ path: names.sheet, bytes: encodePng(sheet) }, json(names.json, value)], {}, frames.length === 1)
}

function tileExporter(options: { resourceRoot?: string; pythonPath?: string; exportGameId?: string | null }): TileKindEntry['exportFiles'] {
  return async (asset, version) => {
    const request = await readTileRequest(asset)
    if (!request) throw new Error('타일 제작 설정을 읽을 수 없습니다.')
    const finish = version.document.finish
    const nativeTileset = asset.meta.nativeTiles && request.settings.kind === 'tileset' && finish?.kind === 'material' && !!finish.terrainPack
    if (!finish || (!nativeTileset && finish.kind !== request.settings.kind)) throw new Error('마무리를 다시 실행하고 확정해 주세요.')
    return exportTileFiles(asset, version, request.settings, finish, {
      resourceRoot: options.resourceRoot ?? process.cwd(), pythonPath: options.pythonPath, workRoot: join(asset.dir, 'work'), exportGameId: options.exportGameId
    })
  }
}

export function kindExporter(asset: AssetHandle, options: { resourceRoot?: string; pythonPath?: string; exportGameId?: string | null } = {}): KindEntry['exportFiles'] | TileKindEntry['exportFiles'] | null {
  if (asset.meta.method !== 'pixel') return null
  if (isTileKind(asset.meta.kind)) return tileExporter(options)
  if (asset.meta.kind === 'prop') return (asset, version) => exportProp(asset, version, options.exportGameId)
  if (asset.meta.kind === 'effect') return (asset, version) => exportEffect(asset, version, options.exportGameId)
  return asset.meta.kind === 'item' ? exportItem : null
}
