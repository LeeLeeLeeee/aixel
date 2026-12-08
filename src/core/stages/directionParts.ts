/**
 * M10f 여러 방향 (design 6-6, 7-3, 7-4). The character's 모형 is turned to each drawn direction: its guide goes to
 * 07 as the direction's reference, its box sets the height and feet the 07 picture is fitted to, and its joints and
 * part mask cut that picture into the direction's own rig (`08-parts-<dir>`), the way 05 and 06 do for the base.
 */
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { Vector3 } from 'three'
import { fitFacing, MANNEQUIN_STAGE, MANNEQUIN_TEMPLATES, type MannequinFit } from '../../shared/mannequin'
import { cameraFor, posedModel, screenBounds, toScreen } from '../../shared/mannequinModel'
import { opaqueBox } from '../../shared/mannequinHandles'
import { DIRECTION_WORDS, DIRECTIONS_STAGE, partsStageDirection, type Direction } from '../../shared/rig'
import type { StageCheck } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import { writeJsonAtomic } from '../fsx'
import { parsePixelDocument, type PixelDocument, type RigPartLayer } from '../methods/pixel/document'
import { guidePng, mannequinLayer } from '../methods/pixel/mannequin'
import { modelFolderJson, skeletonFromModel } from '../methods/pixel/mannequinRig'
import { readRigFolder, writeRigFolder } from '../methods/pixel/rigFolderIo'
import { BODY_KINDS, renderFrame } from '../methods/pixel/render'
import { encodePng, type Rgba } from '../png'
import { documentHash, type InputRef } from '../stage'
import { isPartsStage } from './character'
import { characterModel } from './modelOffer'
import { pixelDocument, reference } from './pictures'
import { runRigPython, writeRigInputs } from './rigPython'
import { readRigChecks, rigCheck, rigLayer, shownSlots } from './rigStages'
import { assertStageInputs, type PixelStageOptions, type PixelStageResult, type PreparedStageRun } from './runs'
import { graphLock, readDraft, readPinned, saveStageArtifacts } from './state'


/** What 07 fits one direction's picture to (Python `directions.target_of`): its height, bottom edge row and centre. */
export interface DirectionTarget {
  height: number
  /** The row under the feet (the picture's last row + 1). */
  bottom: number
  cx: number
}

/**
 * The box each direction's picture should take: the base picture's box changed by as much as the model's projected
 * box changes from the base direction to that one (design 7-3 「07의 키 기준」). A top-down quadruped's `s` is
 * shorter than its `e`; its front feet come lower.
 */
export function directionTargets(fit: MannequinFit, base: Direction, directions: Direction[], picture: Rgba): Partial<Record<Direction, DirectionTarget>> {
  const box = opaqueBox(picture)
  if (!box) throw new Error('기준 그림에 칠한 칸이 없습니다')
  const at = (direction: Direction) => {
    const turned = fitFacing(fit, base, direction)
    return screenBounds(turned, posedModel(turned))
  }
  const from = at(base)
  const out: Partial<Record<Direction, DirectionTarget>> = {}
  for (const direction of directions) {
    const to = at(direction)
    const height = Math.max(1, Math.round((box.bottom - box.top + 1) * (to.bottom - to.top) / (from.bottom - from.top)))
    const bottom = Math.min(picture.height, Math.max(height, box.bottom + 1 + Math.round(to.bottom - from.bottom)))
    const cx = (box.left + box.right) / 2 + ((to.left + to.right) / 2 - (from.left + from.right) / 2)
    out[direction] = { height, bottom, cx: Math.round(cx * 2) / 2 }
  }
  return out
}

/** 「이 방향에서 카메라에 가까운 쪽: 오른팔」: the nearer of each left/right pair of upper limbs, by the model's depth. */
export function nearSides(fit: MannequinFit): string[] {
  const template = MANNEQUIN_TEMPLATES[fit.template]
  const model = posedModel(fit)
  const camera = cameraFor(fit.view)
  const depth = (id: string): number | null => {
    const m = model.world.get(id)
    return m ? toScreen(fit, camera, new Vector3().setFromMatrixPosition(m)).depth : null
  }
  const pairs = fit.template === 'humanoid'
    ? [['arm_l_up', 'arm_r_up', '팔'], ['leg_l_up', 'leg_r_up', '다리']]
    : [['fl_l_up', 'fl_r_up', '앞다리'], ['hl_l_thigh', 'hl_r_thigh', '뒷다리']]
  return pairs.flatMap(([left, right, word]) => {
    const l = depth(left), r = depth(right)
    if (l === null || r === null || Math.abs(l - r) < 0.02) return []
    const near = l > r ? left : right
    const label = template.parts.find(({ id }) => id === near)?.label ?? near
    return [`${l > r ? '왼' : '오른'}${word}(${label})`]
  })
}

/** The character's 모형 behind a confirmed 06 (07's input), or null for a character without one. */
export async function modelBehind(asset: AssetHandle, partsRef: InputRef | undefined): Promise<MannequinFit | null> {
  if (!asset.meta.mannequin || !partsRef || !isPartsStage(partsRef.stageId)) return null
  return (await characterModel(asset, await readPinned(asset, partsRef))).fit
}

/** The 07 guide of each selected direction (part colours, joints, 4×) and what the projection says about it. */
export async function writeDirectionGuides(dir: string, fit: MannequinFit, base: Direction, selected: Direction[], size: { width: number; height: number }, first: number) {
  const images: string[] = []
  const lines: string[] = []
  for (const [index, direction] of selected.entries()) {
    const turned = fitFacing(fit, base, direction)
    const filename = `reference-${String(first + index).padStart(2, '0')}-guide-${direction}.png`
    await writeFile(join(dir, filename), guidePng(turned, fit.rest, size.width, size.height, { joints: true, zoom: 4 }))
    images.push(join(dir, filename))
    const sides = nearSides(turned)
    lines.push(`${filename} — ${DIRECTION_WORDS[direction]}(${direction}) 방향의 모형 가이드(부위 색, 관절 검은 점, 4배). 위치, 크기, 앞뒤 순서를 이 가이드에 맞추세요.${sides.length ? ` 이 방향에서 카메라에 가까운 쪽: ${sides.join(', ')}.` : ''}`)
  }
  return { images, lines }
}

/** The picture of one drawn direction in a 07 document. */
export async function drawnPicture(asset: AssetHandle, doc: PixelDocument, direction: Direction): Promise<Rgba> {
  const frameId = doc.directions?.drawn[direction]
  if (!frameId || !doc.frames.some(({ id }) => id === frameId)) throw new Error(`07 방향 판에 ${direction} 방향 그림이 없습니다`)
  return renderFrame(doc, { blobs: asset.blobs }, frameId, BODY_KINDS)
}

/** An 08 stage's inputs: the direction's 07 picture and the 모형 turned to it. */
export async function directionPartsInputs(asset: AssetHandle, inputs: InputRef[], direction: Direction) {
  const pictureRef = inputs.find(({ stageId }) => stageId === DIRECTIONS_STAGE)
  const modelRef = inputs.find(({ stageId }) => stageId === MANNEQUIN_STAGE)
  if (!pictureRef || !modelRef) throw new Error('07 방향과 모형 단계를 먼저 확정해 주세요')
  const directions = (await readPinned(asset, pictureRef)).document
  const model = mannequinLayer((await readPinned(asset, modelRef)).document)
  if (!model) throw new Error('모형 판에 모형이 없습니다')
  if (!directions.directions) throw new Error('07 방향 판에 방향 목록이 없습니다')
  const picture = await drawnPicture(asset, directions, direction)
  return { picture, palette: directions.palette, fit: fitFacing(model.layer.mannequin, directions.directions.base, direction) }
}

/**
 * 08 부위(<dir>): cuts the direction's 07 picture into parts like 06 does the 04 picture. The joints come from the
 * model turned to the direction (or the draft's, once a person moved them), the model's part mask is the first cut.
 */
export async function runDirectionParts(prepared: PreparedStageRun, dir: string, options: PixelStageOptions): Promise<PixelStageResult> {
  const { asset, ctx, baseDocument } = prepared
  const direction = partsStageDirection(ctx.id)
  const kind = asset.meta.partRig
  if (!direction || !baseDocument) throw new Error('실행할 그림이 없습니다')
  if (kind !== 'biped' && kind !== 'quadruped') throw new Error('08 부위는 모형이 있는 두발이나 네발 캐릭터만 만듭니다')
  await assertStageInputs(prepared)
  options.signal?.throwIfAborted()
  const check = prepared.task.kind === 'check'
  const { picture, palette, fit } = await directionPartsInputs(asset, prepared.inputs, direction)
  const method = { blobs: asset.blobs }
  const pictureBlob = await asset.blobs.put(encodePng(picture), 'png')
  const setup = pixelDocument(picture.width, picture.height, palette, pictureBlob)
  const source = documentHash(baseDocument)
  const py = { resourceRoot: prepared.resourceRoot, pythonPath: options.pythonPath ?? prepared.pythonPath, signal: options.signal }
  const execute = (mode: Parameters<typeof runRigPython>[1]) => runRigPython(dir, mode, source, py)
  options.progress?.('방향 부위를 나눕니다', 0, 1)
  const draft = prepared.draft && !prepared.draft.origin?.pending && prepared.draft.origin?.inputs[0]?.hash === prepared.inputs[0]?.hash
    ? prepared.draft.document : undefined
  const old = check ? baseDocument : draft
  const oldLayer = old && rigLayer(old)
  if (check && !oldLayer?.parts.length) throw new Error('검사할 부위 작업본을 먼저 만들어 주세요')
  const skeleton = oldLayer?.skeleton ?? skeletonFromModel(fit, kind, picture)
  const moves = oldLayer?.moves ?? []
  const joints: RigPartLayer = { id: 'rig', name: '관절', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {}, skeleton }
  const files = check && old && oldLayer
    ? await writeRigFolder(old, oldLayer, method, { char: asset.meta.name, frameId: old.frames[0].id, moves })
    : await writeRigFolder(setup, joints, method, { char: asset.meta.name, frameId: setup.frames[0].id, moves })
  if (!check) shownSlots(files.rig, skeleton)
  await writeRigInputs(dir, files)
  await writeFile(join(dir, 'base.png'), encodePng(picture))
  if (!check) {
    await writeJsonAtomic(join(dir, 'moves.json'), moves)
    await writeJsonAtomic(join(dir, 'model.json'), modelFolderJson(fit, picture.width, picture.height))
  }
  const output = await execute(check ? 'look-input' : 'recut')
  let checks: StageCheck[] = readRigChecks(await output.json('checks.json'))
  const flexFile = ['review/flex-4x.png', 'look/flex-4x.png'].find((name) => output.files.includes(name))
  if (flexFile) {
    const flex = (await asset.blobs.put(await output.read(flexFile), 'png')).hash
    checks = checks.map((c) => (c.id === 'flex' ? { ...c, picture: flex } : c))
  }
  let document = baseDocument
  if (!check) {
    const result = await readRigFolder(await output.rigFolder(), method, { layerId: 'rig', frameId: setup.frames[0].id })
    document = { ...setup, layers: [reference('base-reference', `07 ${direction} 그림`, pictureBlob, false), { ...result.layer, moves: result.moves }] }
  } else {
    await graphLock(asset, async () => {
      options.signal?.throwIfAborted()
      await assertStageInputs(prepared)
      const current = await readDraft(ctx)
      if (!current || documentHash(current.document) !== source) throw new Error('검사하는 사이 리그 작업본이 바뀌었습니다')
      await saveStageArtifacts(ctx, document, { checks, proposals: [] })
    })
  }
  options.progress?.('방향 부위 검사를 마쳤습니다', 1, 1)
  return { document: parsePixelDocument(document), checks, proposals: [] }
}

const HELD = /weapon|sword|blade|dagger|axe|pick|spear|staff|bow|club|hammer|mace|gun|rifle|shield|torch|lantern|무기|칼|검|도끼|곡괭이|창|활|방패|등불/i

/**
 * 「w를 e에서 뒤집으면 칼이 반대 손으로 갑니다」 (design 6-6, 알림): the game mirrors flipped directions, so a held
 * item changes hands there. Only when the confirmed 06 has an `equip` part or a part named like a held item.
 */
export async function flipNotice(asset: AssetHandle, doc: PixelDocument, inputs: InputRef[]): Promise<StageCheck | null> {
  const flips = Object.entries(doc.directions?.flip ?? {}) as [Direction, Direction][]
  const partsRef = inputs.find(({ stageId }) => isPartsStage(stageId))
  if (!flips.length || !partsRef) return null
  const layer = rigLayer((await readPinned(asset, partsRef)).document)
  const held = layer?.parts.filter(({ id, name, role }) => role === 'equip' || (role !== 'fx' && HELD.test(`${id} ${name}`))) ?? []
  if (!held.length) return null
  const item = held[0].name || held[0].id
  return {
    ...rigCheck('flipHand', false, `${flips.map(([to, from]) => `${to}를 ${from}에서 뒤집으면 ${item}이 반대 손으로 갑니다`).join('. ')}. 무기 손이 중요하면 그 방향을 따로 그리세요.`),
    amount: `뒤집기 ${flips.length}개`
  }
}
