/**
 * M10f 여러 방향 (design 6-6, 7-3, 7-4). The character's 모형 is turned to each drawn direction: its guide goes to
 * 07 as the direction's reference, its top can extend the target silhouette above the base picture, and its joints and
 * part mask cut that picture into the direction's own rig (`08-parts-<dir>`), the way 05 and 06 do for the base.
 */
import { join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { Vector3 } from 'three'
import { assetBodyPlan, bodyPlanFor } from '../../shared/bodyPlan'
import { characterViewpoint, type CharacterCamera, DIRECTION_AZIMUTH, fitFacing, type MannequinFit } from '../../shared/mannequin'
import { cameraFor, fitToBox, guideRgba, partMask, posedModel, screenBounds, toScreen, type PosedModel } from '../../shared/mannequinModel'
import { opaqueBox } from '../../shared/mannequinHandles'
import { wordJosa } from '../../shared/korean'
import { DIRECTION_WORDS, DIRECTIONS_STAGE, partsStageDirection, type Direction, type DirectionPlacement, type DirectionSet, directionCheckWords } from '../../shared/rig'
import { skipPatterns } from '../../shared/checkSettings'
import type { StageCheck } from '../../shared/stages'
import type { AssetHandle } from '../asset'
import { checkTrial, readCheckSettings } from '../checkSettings'
import { writeJsonAtomic } from '../fsx'
import { parsePixelDocument, type PixelDocument, type RigPartLayer } from '../methods/pixel/document'
import { guidePng } from '../methods/pixel/mannequin'
import { alignDirectionJoints, applyDirectionJoints, pairedPart, shiftedDirectionCut } from '../methods/pixel/directionJoints'
import { partLabel } from '../methods/pixel/rigNames'
import { asInt } from '../json'
import { rigCutModel, skeletonFromModel } from '../methods/pixel/mannequinRig'
import { readRigFolder, writeRigFolder } from '../methods/pixel/rigFolderIo'
import { BODY_KINDS, renderFrame, rigDrawOrder } from '../methods/pixel/render'
import { decodePng, encodePng, pixelAt, type Rgba } from '../png'
import { documentHash, type InputRef, type VersionFile } from '../stage'
import { isPartsStage } from './character'
import { characterModel } from './modelOffer'
import { body, changedCells, pixelDocument, reference } from './pictures'
import { runRigPython, writeRigInputs } from './rigPython'
import { readRigCheckReport, rigCheck, rigLayer, shownSlots } from './rigStages'
import { assertStageInputs, type PixelStageOptions, type PixelStageResult, type PreparedStageRun } from './runs'
import { graphLock, readDraft, readPinned, saveStageArtifacts, store } from './state'
import { hashJson } from '../hash'
import { bodyPartNames, stageBody } from '../../shared/bodyWords'

function guideBox(fit: MannequinFit, model: PosedModel, { width, height }: Rgba) {
  return opaqueBox({ width, height, data: guideRgba(partMask(fit, model, width, height), null) })
}

/** Compare the art and the guide over the head's columns, so another part cannot supply hat height. */
function heightAboveHead(fit: MannequinFit, model: PosedModel, picture: Rgba): number {
  const head = guideBox(fit, { ...model, parts: model.parts.filter((part) => part.id === 'head') }, picture)
  if (!head) return 0
  const mask = partMask(fit, model, picture.width, picture.height)
  let artTop = head.top
  for (let y = 0; y < head.top; y++) {
    const row = y * picture.width
    for (let x = head.left; x <= head.right; x++) {
      // If a limb crosses above the head, count only art beyond that nearer silhouette edge.
      if (mask.cells[row + x]) return Math.max(0, y - artTop)
      if (picture.data[(row + x) * 4 + 3]) artTop = Math.min(artTop, y)
    }
  }
  return head.top - artTop
}

/** Decide 07's placement once, on the same pixel grid as normalization and 08. */
export function directionPlacements(fit: MannequinFit | null, base: Direction, directions: Direction[], picture: Rgba) {
  const box = opaqueBox(picture)
  if (!box) throw new Error('기준 그림에 칠한 칸이 없습니다')
  const out: NonNullable<DirectionSet['placements']> = {}
  const bottom = box.bottom + 1
  if (bottom < 2 || bottom >= picture.height || picture.width < 3) {
    throw new Error('기준 그림 둘레에 투명 여백을 1픽셀 이상 남겨 주세요')
  }
  const baseCx = (box.left + box.right + 1) / 2
  const baseModel = fit && posedModel(fit)
  const baseBounds = fit && baseModel && screenBounds(fit, baseModel)
  const extraTop = fit && baseModel ? heightAboveHead(fit, baseModel, picture) : 0
  for (const direction of directions) {
    if (!fit || !baseBounds) {
      out[direction] = { target: { height: bottom - Math.max(1, box.top), bottom, cx: Math.max(1, Math.min(picture.width - 1, baseCx)) } }
      continue
    }
    const turned = fitFacing(fit, base, direction)
    const model = posedModel(turned)
    const to = screenBounds(turned, model)
    const projectedCx = baseCx + (to.left + to.right - baseBounds.left - baseBounds.right) / 2
    const head = { ...model, parts: model.parts.filter((part) => part.id === 'head') }
    const topWithHat = extraTop ? Math.min(to.top, screenBounds(turned, head).top - extraTop) : to.top
    const factor = Math.min(1, (picture.width - 2) / (to.right - to.left), (bottom - 1) / (to.bottom - topWithHat))
    const placed = { ...turned, scale: turned.scale * factor }
    const bounds = factor === 1 ? to : screenBounds(placed, model)
    const halfWidth = (bounds.right - bounds.left) / 2
    const cx = Math.max(1 + halfWidth, Math.min(picture.width - 1 - halfWidth, projectedCx))
    const projected = {
      ...placed,
      ground: { x: placed.ground.x + cx - (bounds.left + bounds.right) / 2, y: placed.ground.y + bottom - bounds.bottom }
    }
    const guide = guideBox(projected, model, picture)
    if (!guide) throw new Error(`${DIRECTION_WORDS[direction]} 모형을 발 줄 위에 맞출 수 없습니다`)
    // Continuous mesh bounds and the bottom pixel sampled by the mask can differ.
    const dy = bottom - 1 - guide.bottom
    const aligned = { ...projected, ground: { ...projected.ground, y: projected.ground.y + dy } }
    const headGuide = extraTop ? guideBox(projected, head, picture) : null
    const guideTop = guide.top + dy
    const top = Math.max(1, headGuide ? Math.min(guideTop, headGuide.top + dy - Math.ceil(extraTop * factor)) : guideTop)
    out[direction] = { target: { height: bottom - top, bottom, cx: (guide.left + guide.right + 1) / 2 }, fit: aligned }
  }
  return out
}

/** Replay only the old main rule for 07 versions that predate recorded placements, using their pinned model. */
export function legacyDirectionPlacements(fit: MannequinFit, base: Direction, directions: Direction[], picture: Rgba) {
  const box = opaqueBox(picture)
  if (!box) throw new Error('기준 그림에 칠한 칸이 없습니다')
  const from = screenBounds(fit, posedModel(fit))
  const out: Partial<Record<Direction, DirectionPlacement>> = {}
  for (const direction of directions) {
    const turned = fitFacing(fit, base, direction)
    const to = screenBounds(turned, posedModel(turned))
    const projectedHeight = Math.max(1, Math.round((box.bottom - box.top + 1) * (to.bottom - to.top) / (from.bottom - from.top)))
    const projectedBottom = box.bottom + 1 + Math.round(to.bottom - from.bottom)
    const projectedCx = (box.left + box.right + to.left + to.right - from.left - from.right) / 2
    const bottom = Math.min(picture.height - 1, Math.max(2, projectedBottom))
    const height = Math.min(projectedHeight, bottom - 1)
    const cx = Math.round(projectedCx * 2) / 2
    if (height === projectedHeight && bottom === projectedBottom) {
      out[direction] = { target: { height, bottom, cx }, fit: turned }
      continue
    }
    // Fit the guide and the rig to the same smaller box while keeping the projected foot row when possible.
    const ratio = (to.right - to.left) / (to.bottom - to.top)
    const fittedHeight = Math.min(height, Math.floor((picture.width - 2) / ratio))
    if (fittedHeight < 1) throw new Error(`${DIRECTION_WORDS[direction]} 모형을 둘레 여백이 있는 캔버스에 맞출 수 없습니다`)
    const halfWidth = fittedHeight * ratio / 2
    const fittedCx = Math.max(1 + halfWidth, Math.min(picture.width - 1 - halfWidth, cx))
    const fitted = fitToBox(turned, { left: fittedCx - halfWidth, right: fittedCx + halfWidth - 1, top: bottom - fittedHeight, bottom: bottom - 1 })
    out[direction] = { target: { height: fittedHeight, bottom, cx: fittedCx }, fit: { ...turned, ...fitted } }
  }
  return out
}

/** 「이 방향에서 카메라에 가까운 쪽: 오른팔」: the nearer of each left/right pair of upper limbs, by the model's depth. */
export function nearSides(fit: MannequinFit): string[] {
  const template = bodyPlanFor(fit)
  const model = posedModel(fit)
  const camera = cameraFor(fit.view)
  const depth = (id: string): number | null => {
    const m = model.world.get(id)
    return m ? toScreen(fit, camera, new Vector3().setFromMatrixPosition(m)).depth : null
  }
  return template.sidePairs.flatMap(({ left, right, word }) => {
    const l = depth(left), r = depth(right)
    if (l === null || r === null || Math.abs(l - r) < 0.02) return []
    const near = l > r ? left : right
    const label = template.parts.find(({ id }) => id === near)?.label ?? near
    return [`${l > r ? '왼' : '오른'}${word}(${label})`]
  })
}

/** The character's 모형 behind a confirmed 06 (07's input), or null for a character without one. */
export async function modelBehind(asset: AssetHandle, partsRef: InputRef | undefined, pinnedOnly = false): Promise<MannequinFit | null> {
  if (!asset.meta.mannequin || !partsRef || !isPartsStage(partsRef.stageId)) return null
  return (await characterModel(asset, await readPinned(asset, partsRef), pinnedOnly))?.fit ?? null
}

export function initialDirectionSet(meta: AssetHandle['meta'], model: MannequinFit | null, game: { view: 'top' | 'side'; camera?: CharacterCamera }): DirectionSet {
  // An attached set defines 07 even if an older request lacks the game's camera.
  const point = characterViewpoint(meta.directionSet ? { camera: meta.directionSet } : game, meta)
  const { base } = point
  const set = point.singleOnly ? 'top-down' : point.camera
  if (!model || point.camera !== 'top-down') return { set, base, drawn: {}, flip: {} }
  const facing = (Object.keys(DIRECTION_AZIMUTH) as Direction[]).find((name) => DIRECTION_AZIMUTH[name] === model.view.azimuth)
  return { set, base: facing === 'e' || facing === 's' ? facing : base, drawn: {}, flip: {} }
}

/** The 07 guide of each selected direction (part colours, joints, 4×) and what the projection says about it. */
export async function writeDirectionGuides(dir: string, placements: NonNullable<DirectionSet['placements']>, selected: Direction[], picture: Rgba, first: number) {
  const images: string[] = []
  const lines: string[] = []
  for (const [index, direction] of selected.entries()) {
    const turned = placements[direction]?.fit
    if (!turned) continue
    const filename = `reference-${String(first + index).padStart(2, '0')}-guide-${direction}.png`
    await writeFile(join(dir, filename), guidePng(turned, turned.rest, picture.width, picture.height, { joints: true, zoom: 4 }))
    images.push(join(dir, filename))
    const sides = nearSides(turned)
    lines.push(`${filename} — ${DIRECTION_WORDS[direction]}(${direction}) 방향의 모형 가이드(부위 색, 관절 검은 점, 4배). 위치와 몸 크기를 맞추고, 팔·다리가 카메라 앞뒤에서 겹치거나 가려지는 자세를 이 가이드대로 그리세요.${sides.length ? ` 이 방향에서 카메라에 가까운 쪽: ${sides.join(', ')}.` : ''}`)
  }
  return { images, lines }
}

/** The picture of one drawn direction in a 07 document. */
export async function drawnPicture(asset: AssetHandle, doc: PixelDocument, direction: Direction, dither?: Set<number>): Promise<Rgba> {
  const frameId = doc.directions?.drawn[direction]
  if (!frameId || !doc.frames.some(({ id }) => id === frameId)) throw new Error(`방향 판에 ${direction} 방향 그림이 없습니다`)
  return renderFrame(doc, { blobs: asset.blobs }, frameId, BODY_KINDS, false, dither)
}

/**
 * M10f: how a newer 07 changed one direction's picture. A new 07 that only redrew another direction leaves an 08 as it
 * is (`same`); otherwise the changed cells, or `gone` when the new 07 no longer draws that direction.
 */
export async function directionInputChange(asset: AssetHandle, direction: Direction, used: InputRef, latest: InputRef): Promise<{ same: true } | { same: false; cells: ReturnType<typeof changedCells>; gone: boolean }> {
  const [before, after] = await Promise.all([readPinned(asset, used), readPinned(asset, latest)])
  const old = await drawnPicture(asset, before.document as PixelDocument, direction)
  const fresh = await drawnPicture(asset, after.document as PixelDocument, direction).catch(() => null)
  if (!fresh) return { same: false, cells: changedCells(old, { width: old.width, height: old.height, data: new Uint8Array(old.data.length) }), gone: true }
  const cells = changedCells(old, fresh)
  const oldPlacement = before.document.directions?.placements?.[direction]
  const newPlacement = after.document.directions?.placements?.[direction]
  return cells.length || hashJson(oldPlacement ?? null) !== hashJson(newPlacement ?? null)
    ? { same: false, cells, gone: false } : { same: true }
}

/** Check the current drawing against the floor shared by the guide, direction rig, and export. */
export async function directionGroundChecks(asset: AssetHandle, doc: PixelDocument): Promise<StageCheck[]> {
  const checks: StageCheck[] = []
  const directions = doc.directions
  if (!directions) return checks
  for (const direction of Object.keys(directions.drawn) as Direction[]) {
    const placement = directions.placements?.[direction]
    if (!placement?.fit) continue
    const frameId = directions.drawn[direction]!
    const expected = placement.target.bottom - 1
    const actual = opaqueBox(await drawnPicture(asset, doc, direction))?.bottom
    const id = `${direction}-ground`
    const message = actual === undefined ? '칠한 칸이 없습니다.' : `그림의 맨 아래는 ${actual}줄입니다.`
    const text = `${direction} · 목표 발 줄은 ${expected}줄입니다. ${message}`
    checks.push({ ...rigCheck(id, expected === actual, text, 'block'), ...directionCheckWords(id, text), frameId })
  }
  return checks
}

/** Resolve the same projection for 08 and any motion built from it. */
export async function directionRigPlacement(asset: AssetHandle, version: VersionFile<PixelDocument>, direction: Direction) {
  const { document, inputs } = version
  const directions = document.directions
  if (!directions) throw new Error('방향 판에 방향 목록이 없습니다')
  const placement = directions.placements?.[direction]
  if (placement?.fit) return { fit: placement.fit, groundY: placement.target.bottom - 1 }

  const partsRef = inputs.find(({ stageId }) => isPartsStage(stageId))
  const model = !placement && partsRef ? await modelBehind(asset, partsRef, true).catch(() => null) : null
  if (!partsRef || !model) throw new Error('이 방향을 그릴 때의 모형 배치를 찾을 수 없습니다. 07에서 이 방향을 다시 요청하고 확정해 주세요.')
  const basePicture = await body(asset, (await readPinned(asset, partsRef)).document)
  const fit = legacyDirectionPlacements(model, directions.base, [direction], basePicture)[direction]!.fit!
  return { fit, groundY: undefined }
}

/** An 08 stage's inputs: the direction's 07 picture and the 모형 turned to it. */
export async function directionPartsInputs(asset: AssetHandle, inputs: InputRef[], direction: Direction) {
  const pictureRef = inputs.find(({ stageId }) => stageId === DIRECTIONS_STAGE)
  if (!pictureRef) throw new Error('방향 단계를 먼저 확정해 주세요')
  const version = await readPinned(asset, pictureRef)
  const dither = new Set<number>()
  const picture = await drawnPicture(asset, version.document, direction, dither)
  return { picture, dither, partsRef: version.inputs.find(({ stageId }) => isPartsStage(stageId)), palette: version.document.palette, ...await directionRigPlacement(asset, version, direction) }
}

async function basisColorOwners(asset: AssetHandle, partsRef: InputRef | undefined) {
  const owners = new Map<string, string>()
  if (!partsRef) return owners
  const { document } = await readPinned(asset, partsRef)
  const layer = rigLayer(document)
  if (!layer) return owners
  const shown = new Map<number, { color: string; family: string }>()
  const parts = new Map(layer.parts.map((part) => [part.id, part]))
  const shapes = new Map(layer.shapes.map((shape) => [shape.id, shape.image]))
  for (const placement of rigDrawOrder([...parts.keys()], layer.frames[document.frames[0].id] ?? [])) {
    const { partId, shapeId, swap, x, y } = placement
    const ref = shapes.get(shapeId)
    if (!ref) continue
    const family = parts.get(partId)?.role === 'fx' ? '' : pairedPart(partId)
    const image = decodePng(await asset.blobs.get(ref))
    for (let dy = 0; dy < image.height; dy++) for (let dx = 0; dx < image.width; dx++) {
      const color = pixelAt(image, dx, dy)
      const px = x + dx, py = y + dy
      if (color && px >= 0 && px < document.width && py >= 0 && py < document.height) {
        shown.set(py * document.width + px, { color: swap[color] ?? color, family })
      }
    }
  }
  const shared = new Set<string>()
  for (const { color, family } of shown.values()) {
    if (!family || (owners.has(color) && owners.get(color) !== family)) shared.add(color)
    else owners.set(color, family)
  }
  for (const color of shared) owners.delete(color)
  return owners
}

/**
 * 08 부위(<dir>): cuts the direction's 07 picture into parts like 06 does the 04 picture. The joints come from the
 * model turned to the direction and the direction's art (or the draft's, once a person moved them).
 */
export async function runDirectionParts(prepared: PreparedStageRun, dir: string, options: PixelStageOptions): Promise<PixelStageResult> {
  const { asset, ctx, baseDocument } = prepared
  const direction = partsStageDirection(ctx.id)
  const kind = asset.meta.partRig
  if (!direction || !baseDocument) throw new Error('실행할 그림이 없습니다')
  // M11b (design v4 4-4): any part character with a 모형, whatever its body plan.
  if (!kind || !asset.meta.mannequin || !assetBodyPlan(asset.meta)) throw new Error('부위는 모형이 있는 부위 캐릭터만 만듭니다')
  await assertStageInputs(prepared)
  options.signal?.throwIfAborted()
  const check = prepared.task.kind === 'check'
  const { picture, palette, fit, dither, groundY, partsRef } = await directionPartsInputs(asset, prepared.inputs, direction)
  const method = { blobs: asset.blobs }
  const pictureBlob = await asset.blobs.put(encodePng(picture), 'png')
  const setup = pixelDocument(picture.width, picture.height, palette, pictureBlob)
  const source = documentHash(baseDocument)
  const py = { resourceRoot: prepared.resourceRoot, pythonPath: options.pythonPath ?? prepared.pythonPath, signal: options.signal }
  const skip = skipPatterns(ctx.id, await readCheckSettings(asset), checkTrial())
  options.progress?.('방향 부위를 나눕니다', 0, 1)
  const draft = prepared.draft && !prepared.draft.origin?.pending && prepared.draft.origin?.inputs[0]?.hash === prepared.inputs[0]?.hash
    ? prepared.draft.document : undefined
  const old = check ? baseDocument : draft
  const oldLayer = old && rigLayer(old)
  if (check && !oldLayer?.parts.length) throw new Error('검사할 부위 작업본을 먼저 만들어 주세요')
  // Recut corrects older floors measured at a weapon tip, preserving edited joints. A check reads the draft as is.
  const skeleton = oldLayer?.skeleton ? structuredClone(oldLayer.skeleton) : skeletonFromModel(fit, kind, picture)
  if (!check) {
    if (groundY !== undefined) skeleton.groundY = groundY
    else if (oldLayer?.skeleton) skeleton.groundY = skeletonFromModel(fit, kind, picture).groundY
  }
  const model = rigCutModel(fit, picture, skeleton)
  const hadParts = prepared.draft && rigLayer(prepared.draft.document)?.parts.length
  const fresh = !check && !hadParts && !(await store(ctx).latestVersion())
  const owners = fresh || oldLayer?.directionSetup ? await basisColorOwners(asset, partsRef) : new Map<string, string>()
  const alignment = fresh ? alignDirectionJoints(model, skeleton, picture, owners) : undefined
  if (alignment) applyDirectionJoints(skeleton, alignment.shifts)
  const moves = oldLayer?.moves ?? []
  const joints: RigPartLayer = { id: 'rig', name: '관절', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {}, skeleton }
  const files = check && old && oldLayer
    ? await writeRigFolder(old, oldLayer, method, { char: asset.meta.name, frameId: old.frames[0].id, moves })
    : await writeRigFolder(setup, joints, method, { char: asset.meta.name, frameId: setup.frames[0].id, moves })
  if (!check) shownSlots(files.rig, skeleton)
  await writeRigInputs(dir, files)
  await writeFile(join(dir, 'base.png'), encodePng(picture))
  if (!check) await writeJsonAtomic(join(dir, 'moves.json'), moves)
  // W75: a check run gets the model too, so 「모형보다 넓은 부위」 is judged again and does not vanish on 다시 검사.
  const shifts = alignment?.shifts ?? oldLayer?.directionSetup?.shifts
  await writeJsonAtomic(join(dir, 'model.json'), shifts && Object.keys(shifts).length ? shiftedDirectionCut(model, skeleton, picture, shifts, owners) : model)
  const output = await runRigPython(dir, check ? 'look-input' : 'recut', source, py, { skip, reviewOnly: check, fillSeams: fresh })
  const report = readRigCheckReport(await output.json('checks.json'), bodyPartNames(stageBody(asset.meta)))
  const directionSetup = alignment
    ? { ...alignment, seamCells: asInt(await output.json('seams.json'), '밑칠한 칸 수', 0) }
    : oldLayer?.directionSetup
  let checks = report.checks
  if (directionSetup) {
    const { review, seamCells } = directionSetup
    const label = '직접 확인할 관절'
    const names = bodyPartNames(stageBody(asset.meta))
    if (review.length) checks.push({
      ...rigCheck('direction-joints-review', false, `${review.map((id) => partLabel(id, names)).join(', ')}. 가려졌거나 그림에서 옮길 위치를 하나로 정하기 어렵습니다.`),
      label, amount: `${review.length}개`
    })
    checks.push({ ...rigCheck('direction-seams', true, '처음 부위를 나눌 때 돌리면 드러나는 연결부를 밑칠했습니다.'), label: '회전 연결부 밑칠', amount: `${seamCells}칸` })
  }
  const flexFile = ['review/flex-4x.png', 'look/flex-4x.png'].find((name) => output.files.includes(name))
  if (flexFile) {
    const flex = (await asset.blobs.put(await output.read(flexFile), 'png')).hash
    checks = checks.map((c) => (c.id === 'flex' ? { ...c, picture: flex } : c))
  }
  let document = baseDocument
  if (!check) {
    const result = await readRigFolder(await output.rigFolder(), method, { layerId: 'rig', frameId: setup.frames[0].id, dither })
    document = { ...setup, layers: [reference('base-reference', `07 ${direction} 그림`, pictureBlob, false), { ...result.layer, moves: result.moves, ...(directionSetup ? { directionSetup } : {}) }] }
  } else {
    await graphLock(asset, async () => {
      options.signal?.throwIfAborted()
      await assertStageInputs(prepared)
      const current = await readDraft(ctx)
      if (!current || documentHash(current.document) !== source) throw new Error('검사하는 사이 리그 작업본이 바뀌었습니다')
      await saveStageArtifacts(ctx, document, { checks, proposals: [], skipped: report.skipped })
    })
  }
  options.progress?.('방향 부위 검사를 마쳤습니다', 1, 1)
  return { document: parsePixelDocument(document), checks, proposals: [], skipped: report.skipped }
}

const HELD = /weapon|sword|blade|dagger|axe|pick|spear|staff|bow|club|hammer|mace|gun|rifle|shield|torch|lantern|무기|칼|검|도끼|곡괭이|창|활|방패|등불/i

/**
 * 「w를 e에서 뒤집으면 칼이 반대 손으로 갑니다」 (design 6-6, 알림): the game mirrors flipped directions, so a held
 * item changes hands there. Said for every flip, since an item may be drawn on the arm itself; the confirmed 06's
 * `equip` part, or a part named like a held item, gives the item's name. Never blocks.
 */
/** The confirmed 06's held item: its `equip` part, or a part named like a held item (sword, torch, 방패…). */
export function heldPart(layer: RigPartLayer | undefined): RigPartLayer['parts'][number] | undefined {
  return layer?.parts.find(({ id, name, role }) => role === 'equip' || (role !== 'fx' && HELD.test(`${id} ${name}`)))
}

export async function flipNotice(asset: AssetHandle, doc: PixelDocument, inputs: InputRef[]): Promise<StageCheck | null> {
  const flips = Object.entries(doc.directions?.flip ?? {}) as [Direction, Direction][]
  if (!flips.length) return null
  const partsRef = inputs.find(({ stageId }) => isPartsStage(stageId))
  const layer = partsRef ? rigLayer((await readPinned(asset, partsRef)).document) : null
  const held = heldPart(layer ?? undefined)
  const item = held ? `${held.name || held.id}${wordJosa(held.name || held.id, '이', '가')}` : '든 물건과 쓰는 손이'
  return {
    ...rigCheck('flipHand', false, `${flips.map(([to, from]) => `${DIRECTION_WORDS[to]}(${to})${wordJosa(DIRECTION_WORDS[to], '은', '는')} ${DIRECTION_WORDS[from]}(${from}) 그림을 뒤집으므로 ${item} 반대 손으로 갑니다`).join('. ')}. 손이 중요하면 그 방향을 따로 그리세요.`),
    amount: `뒤집기 ${flips.length}개`
  }
}
