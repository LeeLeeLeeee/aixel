import { access, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { colorVariant } from '../../src/core/colorVariant'
import { applyValueChange, isValueChange } from '../../src/core/edits'
import type { PixelDocument, RigBone, RigPartLayer } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { hiddenCells, moveCells, paintShape, reorderParts, setPartOrder, setPartPoint } from '../../src/core/methods/pixel/rigChanges'
import { rigSlotIds } from '../../src/core/methods/pixel/rigFolderIo'
import { partOwners } from '../../src/core/methods/pixel/rigOverlay'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { DIRECTION_SETS } from '../../src/shared/rig'
import type { PartGuides } from '../../src/shared/partGuides'
import { documentHash, StageStore, type InputRef } from '../../src/core/stage'
import { createCharacter, JOINTS, PARTS, PIXEL, TOUCH } from '../../src/core/stages/character'
import { readCharacterTasks, restoreVersionAsDraft } from '../../src/core/stages/characterTasks'
import { changedCells, partColorIds, partColorPreview, pixelDocument, preview } from '../../src/core/stages/pictures'
import { keepBoundaryMoves } from '../../src/core/stages/partEdits'
import { preparePose, confirmPoseTask, previewPoseKeep } from '../../src/core/stages/poseTaskWork'
import { rigLayer, setupInputs } from '../../src/core/stages/rigStages'
import { prepareStageRun, runPixelStage } from '../../src/core/stages/runs'
import { confirmStage, stageArtifactsOf, versionRef } from '../../src/core/stages/state'
import { calculatePoseJoints, calculatePoseParts } from '../../src/core/stages/taskPose'
import { EditorSession } from '../../src/main/editorService'
import { colorsOf } from '../fixtures/rigCharacter'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { pythonPath }
type Blobs = Awaited<ReturnType<typeof poseInputs>>['asset']['blobs']

async function poseInputs() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '병정', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
  const box = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const fit = {
    ...initialFit('humanoid', { azimuth: 270, elevation: 0 }, box),
    rest: { 'arm_l_up.raise': 25, 'arm_r_up.raise': -25, 'leg_l_up.raise': 20, 'leg_r_up.raise': -20, 'leg_l_lo.bend': 15, 'leg_r_lo.bend': 15 }
  }
  const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
  const palette = [...colorsOf(picture), '#ff00ff']
  const touch = pixelDocument(64, 64, palette, await asset.blobs.put(encodePng(picture), 'png'))
  const model = { ...touch, layers: [...touch.layers, {
    id: 'model', name: '모형', kind: 'rig-part' as const, visible: true, parts: [], shapes: [], frames: {}, mannequin: fit
  }] }
  return { asset, touch, model }
}

function withRig(document: PixelDocument, layer: RigPartLayer): PixelDocument {
  return { ...document, layers: document.layers.map((item) => item.id === layer.id ? layer : item) }
}

function moveJoint(document: PixelDocument, id: string, dx: number, dy = 0): PixelDocument {
  const layer = rigLayer(document)!
  const skeleton = layer.skeleton!
  const move = (bone: RigBone) => bone.id === id ? { ...bone, pivot: { x: bone.pivot.x + dx, y: bone.pivot.y + dy } } : bone
  return withRig(document, { ...layer, skeleton: { ...skeleton, bones: skeleton.bones.map(move) } })
}

async function ownerNames(document: PixelDocument, blobs: Blobs) {
  const layer = rigLayer(document)!
  const images = new Map(await Promise.all(layer.shapes.map(async ({ image }) => [image.hash, decodePng(await blobs.get(image))] as const)))
  const owners = partOwners(layer, document.frames[0].id, images, document.width, document.height)
  return Array.from(owners, (index) => layer.parts[index]?.id)
}

async function coveredPaint(document: PixelDocument, blobs: Blobs) {
  const layer = rigLayer(document)!
  const frame = document.frames[0].id
  const spots = []
  for (const place of layer.frames[frame]) {
    const hidden = await hiddenCells(document, { blobs }, layer, frame, place.shapeId)
    const shape = layer.shapes.find(({ id }) => id === place.shapeId)!
    const image = decodePng(await blobs.get(shape.image))
    for (const cell of hidden) {
      const [x, y] = cell.split(',').map(Number)
      const before = pixelAt(image, x, y)
      if (before && place.x + x >= 0 && place.y + y >= 0 && place.x + x < document.width && place.y + y < document.height) {
        spots.push({ place, x, y, before })
      }
    }
  }
  return spots
}

describe.skipIf(!pythonPath)('자세 계산', { timeout: 60_000 }, () => {
  it('손질과 모형 문서만으로 관절을 만들고, 옮긴 관절로 작업본이나 확정 판 없이 부위를 자른다', async () => {
    const inputs = await poseInputs()
    const joints = await calculatePoseJoints(inputs, options)
    const layer = rigLayer(joints.document)!
    const skeleton = layer.skeleton!
    const bone = skeleton.bones.find(({ id }) => id === 'neck')!
    const moved = { ...joints.document, layers: joints.document.layers.map((item) => item.id === layer.id ? {
      ...layer, skeleton: { ...skeleton, bones: skeleton.bones.map((item) => item === bone ? {
        ...bone, pivot: { ...bone.pivot, x: bone.pivot.x + 1 }
      } : item) }
    } : item) }
    const parts = await calculatePoseParts({ ...inputs, joints: moved }, options)
    expect(parts.kind).toBe('ready')
    if (parts.kind !== 'ready') return
    expect(rigLayer(parts.result.document)?.parts.length).toBeGreaterThan(1)
    expect(rigLayer(parts.result.document)?.skeleton?.bones.find(({ id }) => id === 'neck')?.pivot.x).toBe(bone.pivot.x + 1)
    expect(parts.result.checks.find(({ id }) => id === 'recompose')?.ok).toBe(true)
    for (const stageId of [JOINTS, PARTS]) {
      const store = new StageStore(inputs.asset, stageId)
      expect(await store.hasDraft()).toBe(false)
      expect(await store.latestVersion()).toBeNull()
    }
  })

  it('관절을 옮겨 다시 자를 때 부위의 붙는 점과 도는 점을 옮긴 거리를 유지한다', async () => {
    const { asset, touch, model } = await poseInputs()
    const { document: joints } = await calculatePoseJoints({ asset, touch, model }, options)
    const first = await calculatePoseParts({ asset, touch, joints }, options)
    if (first.kind !== 'ready') throw new Error('첫 재단 결과가 없습니다')
    const baseline = first.baseline
    const rig = rigLayer(baseline)!
    const part = rig.parts.find(({ id }) => id === 'arm_l_lo')!
    const anchored = setPartPoint(baseline, rig.id, part.id, 'anchor', { before: part.anchor, after: { x: part.anchor.x + 1, y: part.anchor.y } })
    let document = anchored.filter(isValueChange).reduce((doc, change) => applyValueChange(doc, change, 'forward'), baseline)
    const turned = setPartPoint(document, rig.id, part.id, 'pivot', { before: part.pivot, after: { x: part.pivot.x, y: part.pivot.y + 2 } })
    document = turned.filter(isValueChange).reduce((doc, change) => applyValueChange(doc, change, 'forward'), document)

    const moved = moveJoint(joints, part.joint!, 3)
    const recut = await calculatePoseParts({ asset, touch, joints: moved, prior: { baseline, document } }, options)
    expect(recut.kind).toBe('ready')
    if (recut.kind !== 'ready') return
    const raw = rigLayer(recut.baseline)!.parts.find(({ id }) => id === part.id)!
    expect(raw.anchor.x).toBe(part.anchor.x + 3)
    expect(rigLayer(recut.result.document)!.parts.find(({ id }) => id === part.id)).toMatchObject({
      anchor: { x: raw.anchor.x + 1, y: raw.anchor.y }, pivot: { x: raw.pivot.x, y: raw.pivot.y + 2 }
    })
    expect(recut.result.checks.find(({ id }) => id === 'recompose')?.ok).toBe(true)

    const layer = rigLayer(moved)!
    const skeleton = layer.skeleton!
    const hidden = withRig(moved, { ...layer, skeleton: {
      ...skeleton, slots: skeleton.slots!.map((slot) => slot.id === part.id ? { ...slot, shown: false } : slot)
    } })
    expect(await calculatePoseParts({ asset, touch, joints: hidden, prior: { baseline, document } }, options)).toMatchObject({
      kind: 'conflict', previous: document, unkeptPoints: [{ partId: part.id, point: 'anchor' }, { partId: part.id, point: 'pivot' }]
    })
  })

  it('경계 이동의 원래 부위가 바뀌거나 칸이 지워지면 비교 결과를 돌려주고 나머지 이동을 유지한다', async () => {
    const { asset, touch, model } = await poseInputs()
    const { document: joints } = await calculatePoseJoints({ asset, touch, model }, options)
    const first = await calculatePoseParts({ asset, touch, joints }, options)
    const moved = moveJoint(joints, 'arm_l_lo', 6, 2)
    const raw = await calculatePoseParts({ asset, touch, joints: moved }, options)
    if (first.kind !== 'ready' || raw.kind !== 'ready') throw new Error('재단 결과가 없습니다')
    const baseline = first.baseline
    const layer = rigLayer(baseline)!
    const [oldOwners, newOwners] = await Promise.all([ownerNames(baseline, asset.blobs), ownerNames(raw.baseline, asset.blobs)])
    const resolved = oldOwners.findIndex((from, i) => from && newOwners[i] && from !== newOwners[i])
    expect(resolved).toBeGreaterThanOrEqual(0)
    expect(await keepBoundaryMoves(raw.baseline, baseline, [{
      part: newOwners[resolved]!, cells: [[resolved % touch.width, Math.floor(resolved / touch.width)]]
    }], { blobs: asset.blobs })).toEqual({ kept: [], unkeptMoves: [] })
    const to = layer.parts.at(-1)!.id
    const changed = oldOwners.findIndex((from, i) => from && from !== to && newOwners[i] && newOwners[i] !== from && newOwners[i] !== to)
    const steady = oldOwners.flatMap((from, i) => from && from !== to && newOwners[i] === from ? [i] : []).slice(0, 2)
    expect(changed).toBeGreaterThanOrEqual(0)
    expect(steady).toHaveLength(2)
    const cells = [changed, ...steady].map((i) => ({ x: i % touch.width, y: Math.floor(i / touch.width), from: oldOwners[i]! }))
    const [changedCell, erasedCell, safeCell] = cells
    const edits = await moveCells(baseline, { blobs: asset.blobs }, layer.id, baseline.frames[0].id, to, cells)
    const document = edits.filter(isValueChange).reduce((doc, change) => applyValueChange(doc, change, 'forward'), baseline)
    const pictureLayer = touch.layers[0]
    if (pictureLayer.kind !== 'pixel') throw new Error('손질 그림의 픽셀 레이어가 없습니다')
    const frame = touch.frames[0].id
    const cel = pictureLayer.cels[frame]
    const picture = decodePng(await asset.blobs.get(cel.image))
    setPixel(picture, erasedCell.x, erasedCell.y, null)
    const erased = { ...touch, layers: [{ ...pictureLayer, cels: { [frame]: { ...cel, image: await asset.blobs.put(encodePng(picture), 'png') } } }] }
    const source = { asset, touch: erased, joints: moved, prior: { baseline, document } }
    const conflict = await calculatePoseParts(source, options)
    expect(conflict).toMatchObject({ kind: 'conflict', previous: document,
      unkeptMoves: [{ part: to, cells: [[changedCell.x, changedCell.y], [erasedCell.x, erasedCell.y]] }] })
    if (conflict.kind !== 'conflict') return
    const fresh = await calculatePoseParts(source, options, { kind: 'fresh', sourceHash: conflict.sourceHash })
    expect(fresh).toMatchObject({ kind: 'ready' })
    if (fresh.kind !== 'ready') return
    expect(rigLayer(fresh.result.document)?.moves).toEqual([{ part: to, cells: [[safeCell.x, safeCell.y]] }])
    expect(rigLayer(fresh.baseline)?.moves).toEqual([])
    const owners = await ownerNames(fresh.result.document, asset.blobs)
    expect(owners[changed]).toBe(newOwners[changed])
    expect(owners[steady[0]]).toBeUndefined()
    expect(owners[steady[1]]).toBe(to)
    expect(await calculatePoseParts({ ...source, prior: { baseline: fresh.baseline, document: fresh.result.document } }, options))
      .toMatchObject({ kind: 'ready', result: { document: fresh.result.document } })

    const paintedSource = { ...source, guideRecut: true }
    const spots = await coveredPaint(document, asset.blobs)
    const newSpots = await coveredPaint(fresh.result.document, asset.blobs)
    const spot = spots.find(({ place, x, y }) => newSpots.some((next) => next.place.partId === place.partId &&
      next.place.x + next.x === place.x + x && next.place.y + next.y === place.y + y))!
    expect(spot).toBeDefined()
    const paint = await paintShape(document, { blobs: asset.blobs }, layer.id, spot.place.shapeId,
      [{ x: spot.x, y: spot.y, before: spot.before, after: '#ff00ff' }], { mode: 'setup' })
    paintedSource.prior = { baseline, document: paint.filter(isValueChange).reduce((doc, change) => applyValueChange(doc, change, 'forward'), document) }
    const choice = await calculatePoseParts(paintedSource, options)
    expect(choice).toMatchObject({ kind: 'choice', hidden: [expect.objectContaining({ after: '#ff00ff' })] })
    const discard = await calculatePoseParts(paintedSource, options, { kind: 'fresh', sourceHash: choice.sourceHash })
    expect(discard).toMatchObject({ kind: 'conflict', discardHidden: true, unkeptMoves: conflict.unkeptMoves })
    const afterDiscard = await calculatePoseParts(paintedSource, options, { kind: 'fresh', sourceHash: discard.sourceHash })
    expect(afterDiscard).toMatchObject({ kind: 'ready', result: { document: fresh.result.document } })

    const keep = await calculatePoseParts(paintedSource, options, { kind: 'keep', sourceHash: choice.sourceHash })
    expect(keep).toMatchObject({ kind: 'conflict', discardHidden: false })
    expect(keep.sourceHash).not.toBe(discard.sourceHash)
    const afterKeep = await calculatePoseParts(paintedSource, options, { kind: 'fresh', sourceHash: keep.sourceHash })
    expect(afterKeep.kind).toBe('ready')
    if (afterKeep.kind !== 'ready') throw new Error('칠을 유지한 결과가 없습니다')
    expect(afterKeep.result.document).not.toEqual(fresh.result.document)
  })

  it('새 손질 팔레트에서 이펙트의 실제 색을 유지하고 쓸 수 없는 색은 충돌로 돌려준다', async () => {
    const { asset, touch, model } = await poseInputs()
    const { document: joints } = await calculatePoseJoints({ asset, touch, model }, options)
    const layer = rigLayer(joints)!
    const skeleton = layer.skeleton!
    const bone = skeleton.bones[0].id
    const withEffect = withRig(joints, { ...layer, skeleton: { ...skeleton, slots: [
      ...skeleton.slots!, { id: 'spark', bone, bones: [bone], shown: false, fx: true }
    ] } })
    const source = { asset, touch, joints: withEffect }
    const first = await calculatePoseParts(source, options)
    if (first.kind !== 'ready') throw new Error('첫 재단 결과가 없습니다')
    const baseline = first.baseline
    const rig = rigLayer(baseline)!
    const frame = baseline.frames[0].id
    const spark = blankImage(1, 1)
    setPixel(spark, 0, 0, '#ff00ff')
    const shape = { id: 'spark.base', partId: 'spark', name: 'base', image: await asset.blobs.put(encodePng(spark), 'png') }
    const document = withRig(baseline, { ...rig,
      parts: [...rig.parts, { id: 'spark', name: '이펙트', parent: null, joint: bone, role: 'fx', anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } }],
      shapes: [...rig.shapes, shape], frames: { [frame]: [...rig.frames[frame], { partId: 'spark', shapeId: shape.id, x: 0, y: 0, z: 0, swap: {} }] }
    })
    const prior = { baseline, document }
    const reordered = await calculatePoseParts({ ...source, prior, touch: { ...touch, palette: [...touch.palette].reverse() } }, options)
    expect(reordered.kind).toBe('ready')
    if (reordered.kind !== 'ready') return
    expect(rigLayer(reordered.result.document)?.shapes.find(({ id }) => id === shape.id)?.image).toEqual(shape.image)

    const changed = { ...source, prior, touch: { ...touch, palette: touch.palette.filter((color) => color !== '#ff00ff') } }
    const conflict = await calculatePoseParts(changed, options)
    expect(conflict).toMatchObject({ kind: 'conflict', previous: document, unkeptFx: [{ partId: 'spark', colors: ['#ff00ff'] }] })
    if (conflict.kind !== 'conflict') return
    const fresh = await calculatePoseParts(changed, options, { kind: 'fresh', sourceHash: conflict.sourceHash })
    expect(fresh).toMatchObject({ kind: 'ready', result: { document: conflict.cut } })
  })

  it('가려진 칸에 대한 선택을 먼저 묻고, 유지·새로 자르기·취소와 오래된 선택을 구별한다', async () => {
    const inputs = await poseInputs()
    const { document: joints } = await calculatePoseJoints(inputs, options)
    const source = { ...inputs, joints }
    const first = await calculatePoseParts(source, options)
    if (first.kind !== 'ready') throw new Error('첫 재단 결과가 없습니다')
    const baseline = first.result.document
    const layer = rigLayer(baseline)!
    const context = { blobs: inputs.asset.blobs }
    const spots = await coveredPaint(baseline, context.blobs)
    expect(spots.length).toBeGreaterThan(1)
    let document = baseline
    const edits = [spots[0], spots[1]].map(({ place, x, y, before }, index) => ({
      place, x, y, before, after: index === 0 ? '#ff00ff' : null
    }))
    for (const { place, ...cell } of edits) {
      for (const change of await paintShape(document, context, layer.id, place.shapeId, [cell], { mode: 'setup', dither: cell.after === null ? undefined : true })) {
        if (!isValueChange(change)) throw new Error('예상과 다른 편집')
        document = applyValueChange(document, change, 'forward')
      }
    }
    const prior = { baseline, document }
    // This path must work before Python can run.
    const request = { ...source, prior }
    const choice = await calculatePoseParts(request, { pythonPath: '/missing/python' })
    expect(choice.kind).toBe('choice')
    if (choice.kind !== 'choice') return
    expect(choice.hidden).toEqual(edits.map(({ place, x, y, before, after }) => ({
      partId: place.partId, x: x + place.x, y: y + place.y, before, after, ...(after === null ? {} : { dither: true })
    })))
    expect(await calculatePoseParts(request, { pythonPath: '/missing/python' }, { kind: 'cancel', sourceHash: choice.sourceHash })).toMatchObject({ kind: 'cancelled' })
    await expect(calculatePoseParts({ ...request, prior: { baseline, document: { ...document, palette: document.palette.slice().reverse() } } }, options,
      { kind: 'keep', sourceHash: choice.sourceHash })).rejects.toThrow('바뀌었습니다')
    const kept = await calculatePoseParts(request, options, { kind: 'keep', sourceHash: choice.sourceHash })
    expect(kept.kind).toBe('ready')
    if (kept.kind !== 'ready') return
    expect(kept.baseline).toEqual(baseline)
    expect(kept.result.document).toEqual(document)
    const fresh = await calculatePoseParts(request, options, { kind: 'fresh', sourceHash: choice.sourceHash })
    expect(fresh).toMatchObject({ kind: 'ready', result: { document: baseline } })

    const newTouch = { ...inputs.touch, palette: inputs.touch.palette.filter((color) => color !== '#ff00ff') }
    const changed = { ...request, touch: newTouch }
    const again = await calculatePoseParts(changed, options)
    expect(again.kind).toBe('choice')
    if (again.kind !== 'choice') return
    const conflict = await calculatePoseParts(changed, options, { kind: 'keep', sourceHash: again.sourceHash })
    const raw = await calculatePoseParts({ ...source, touch: newTouch }, options)
    if (raw.kind !== 'ready') throw new Error('다시 자른 결과가 없습니다')
    expect(conflict).toMatchObject({
      kind: 'conflict', previous: document,
      unkept: [{ partId: edits[0].place.partId, after: '#ff00ff' }]
    })
    if (conflict.kind !== 'conflict') return
    // 리뷰 1: 「새로 자르기」 after the conflict keeps the hidden cell that could move (the erased one) and drops only the
    // colour the new palette lacks. The conflict's cut already shows that result.
    expect(conflict.cut).not.toEqual(raw.result.document)
    const partly = await calculatePoseParts(changed, options, { kind: 'fresh', sourceHash: conflict.sourceHash })
    if (partly.kind !== 'ready') throw new Error('옮길 수 있는 칸을 남긴 결과가 없습니다')
    expect(partly.result.document).toEqual(conflict.cut)
    const spot = edits[1]
    const keptLayer = rigLayer(partly.result.document)!
    const at = keptLayer.frames[partly.result.document.frames[0].id].find(({ partId }) => partId === spot.place.partId)!
    const image = decodePng(await inputs.asset.blobs.get(keptLayer.shapes.find(({ id }) => id === at.shapeId)!.image))
    expect(pixelAt(image, spot.x + spot.place.x - at.x, spot.y + spot.place.y - at.y)).toBeNull()
    // The first question's 「새로 자르기」 still drops every painted hidden cell.
    expect(await calculatePoseParts(changed, options, { kind: 'fresh', sourceHash: again.sourceHash })).toMatchObject({ kind: 'ready', result: { document: raw.result.document } })
  })

  it('실제로 관절을 옮기면 여전히 가려진 칸의 색과 디더를 유지하고 드러난 칸을 충돌로 돌려준다', async () => {
    const { asset, touch, model } = await poseInputs()
    const { document: joints } = await calculatePoseJoints({ asset, touch, model }, options)
    const first = await calculatePoseParts({ asset, touch, joints }, options)
    if (first.kind !== 'ready') throw new Error('재단 결과가 없습니다')
    const baseline = first.baseline
    const context = { blobs: asset.blobs }
    const oldSpots = await coveredPaint(baseline, asset.blobs)
    const sameCell = (a: typeof oldSpots[number], b: typeof oldSpots[number]) => a.place.partId === b.place.partId &&
      a.x + a.place.x === b.x + b.place.x && a.y + a.place.y === b.y + b.place.y
    const moved = moveJoint(joints, 'arm_r_lo', 6, 2)
    const raw = await calculatePoseParts({ asset, touch, joints: moved }, options)
    if (raw.kind !== 'ready') throw new Error('재단 결과가 없습니다')
    const newSpots = await coveredPaint(raw.baseline, asset.blobs)
    const owners = await ownerNames(raw.baseline, asset.blobs)
    const covered = oldSpots.find((spot) => newSpots.some((next) => sameCell(spot, next)))
    const revealed = oldSpots.find(({ place, x, y }) => owners[(y + place.y) * touch.width + x + place.x] === place.partId)
    if (!covered || !revealed) throw new Error('관절 이동 뒤 가려진 칸과 드러난 칸이 모두 필요합니다')
    for (const spot of [covered, revealed]) {
      const { place, ...cell } = spot
      const edits = await paintShape(baseline, context, rigLayer(baseline)!.id, place.shapeId, [{ ...cell, after: '#ff00ff' }],
        { mode: 'setup', dither: true })
      const document = edits.filter(isValueChange).reduce((doc, change) => applyValueChange(doc, change, 'forward'), baseline)
      const source = { asset, touch, joints: moved, prior: { baseline, document } }
      const choice = await calculatePoseParts(source, options)
      if (choice.kind !== 'choice') throw new Error('가려진 칸을 유지할지 물어야 합니다')
      const result = await calculatePoseParts(source, options, { kind: 'keep', sourceHash: choice.sourceHash })
      const x = cell.x + place.x, y = cell.y + place.y
      if (spot === revealed) {
        expect(result).toMatchObject({ kind: 'conflict', previous: document, cut: raw.baseline,
          unkept: [{ partId: place.partId, x, y, after: '#ff00ff', dither: true }] })
        continue
      }
      expect(result.kind).toBe('ready')
      if (result.kind !== 'ready') continue
      const layer = rigLayer(result.result.document)!
      const at = layer.frames[result.result.document.frames[0].id].find(({ partId }) => partId === place.partId)!
      const shape = layer.shapes.find(({ id }) => id === at.shapeId)!
      const image = decodePng(await asset.blobs.get(shape.image))
      expect(pixelAt(image, x - at.x, y - at.y)).toBe('#ff00ff')
      expect(shape.dither).toContainEqual({ x: x - at.x, y: y - at.y })
    }
  })
})

it('부위를 합친 그림과 가려진 칸은 작업본을 우선하고, 작업본이 없으면 확정 판에서 읽는다', async () => {
  const { asset } = await poseInputs()
  const target = { root: asset.lib.root, assetId: asset.meta.assetId }
  expect((await readCharacterTasks(target)).pose).toMatchObject({ partsPreview: null, hiddenParts: [] })
  const back = blankImage(4, 1)
  const front = blankImage(3, 1)
  for (const x of [1, 2]) setPixel(back, x, 0, '#ff00ff')
  for (const x of [0, 1, 2]) setPixel(front, x, 0, '#112233')
  const base = pixelDocument(4, 3, ['#ff00ff', '#112233'], await asset.blobs.put(encodePng(blankImage(4, 3)), 'png'))
  const frame = base.frames[0].id
  const blob = async (image: typeof back) => asset.blobs.put(encodePng(image), 'png')
  const parts = ['back', 'front'].map((id) => ({
    id, name: id, parent: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 }
  }))
  const document: PixelDocument = { ...base, layers: [{
    id: 'parts', name: '부위', kind: 'rig-part', visible: true, parts,
    shapes: [{ id: 'back.base', partId: 'back', name: 'base', image: await blob(back) },
      { id: 'front.base', partId: 'front', name: 'base', image: await blob(front) }],
    frames: { [frame]: [
      { partId: 'back', shapeId: 'back.base', x: -1, y: 1, z: 0, swap: {} },
      { partId: 'front', shapeId: 'front.base', x: 0, y: 1, z: 0, swap: {} }
    ] }
  }] }
  const stage = new StageStore<PixelDocument>(asset, PARTS)
  await stage.createDraft(document, 'human')
  await stage.commitVersion('human')
  await stage.archiveDraft(await stage.readDraft())
  const confirmed = await readCharacterTasks(target)
  expect(confirmed.pose).toMatchObject({
    partsPreview: await preview(asset, document),
    hiddenParts: [{ id: 'back', spans: [
      { x: 0, y: 1, width: 2, painted: true },
      { x: 2, y: 1, width: 1, painted: false }
    ] }]
  })
  const tinted = confirmed.stages.find(({ def }) => def.id === PARTS)?.versions[0].preview
  expect(tinted).toBeTruthy()
  expect(tinted).not.toBe(confirmed.pose?.partsPreview)

  const layer = rigLayer(document)!
  const moved = withRig(document, { ...layer, frames: { [frame]: layer.frames[frame].map((place) =>
    place.partId === 'front' ? { ...place, x: 2 } : place) } })
  await stage.createDraft(moved, 'human')
  expect((await readCharacterTasks(target)).pose).toMatchObject({
    partsPreview: await preview(asset, moved),
    hiddenParts: [{ id: 'back', spans: [{ x: 2, y: 1, width: 1, painted: false }] }]
  })
  const guides: PartGuides = {
    v: 1, width: 4, height: 3, direction: 'n', bodyPlan: null,
    touch: { assetId: asset.meta.assetId, stageId: TOUCH, version: 1, hash: documentHash(base) },
    groups: [{ id: 'back-guide', parts: ['back'], shapes: [{ kind: 'rect', center: { x: 1.5, y: 1 }, width: 1, height: 1 }] }]
  }
  await stage.replaceDraft(withRig(document, { ...layer, guides }), 'human', { inputs: [], startedFrom: null }, await stage.readDraft())
  expect((await readCharacterTasks(target)).pose?.guideCounts)
    .toEqual([{ id: 'back-guide', order: 1, losingPixels: 1, hiddenArea: 2 }])
})

describe.skipIf(!pythonPath)('자세 확인 일', { timeout: 60_000 }, () => {
  async function preparedPose() {
    const { asset, model, touch } = await poseInputs()
    const target = { root: asset.lib.root, assetId: asset.meta.assetId, taskId: 'pose' as const }
    const source = new StageStore<PixelDocument>(asset, TOUCH)
    const modelStage = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    const parts = new StageStore<PixelDocument>(asset, PARTS)
    await source.createDraft(touch, 'human')
    const ref = versionRef(asset, await source.commitVersion('human'))
    await modelStage.createDraft(model, 'human', { inputs: [ref], startedFrom: ref })
    await preparePose(target, { kind: 'model' }, options)
    await preparePose(target, { kind: 'calculate' }, options)
    const current = async () => (await readCharacterTasks(target)).tasks.find(({ id }) => id === 'pose')!
    const confirm = async () => confirmPoseTask(target, { confirmHash: (await current()).confirmHash! })
    const newerTouch = async () => {
      await source.replaceDraft({ ...touch, palette: touch.palette.filter((color) => color !== '#ff00ff') }, 'human',
        { inputs: [], startedFrom: ref }, await source.readDraft())
      return source.commitVersion('human')
    }
    const checkRun = async (stage: StageStore<PixelDocument>) => prepareStageRun({
      target: { ...target, stageId: stage.stageId }, worker: { type: 'app', job: 'script', name: '다시 검사' },
      task: { kind: 'check', question: '다시 검사' }, seenDraftHash: documentHash((await stage.readDraft()).document)
    }, options)
    return { asset, target, touch, modelStage, joints, parts, ref, current, confirm, newerTouch, checkRun }
  }

  it('자세 계산에 실제로 쓴 관절 작업본이 바뀌면 부위 확정을 막는다', async () => {
    const { target, joints } = await preparedPose()
    const draft = await joints.readDraft()
    await joints.replaceDraft(moveJoint(draft.document, 'arm_r_lo', 1), 'human', draft.origin!, draft)
    const parts = (await readCharacterTasks(target)).stages.find(({ def }) => def.id === PARTS)!
    expect(parts.confirmWhy).toContain('앞 작업본이 바뀌었습니다')
  })

  it('색 변형을 처음 열거나 예전 작업본을 다시 열면 관절 확정판을 쓰고, 복원 후 관절이 바뀌면 막는다', async () => {
    const { target, confirm } = await preparedPose()
    await confirm()
    const { root, assetId } = target
    const view = (await colorVariant(root, assetId, { kind: 'open' })).view!
    const from = view.colors[0]
    const made = await colorVariant(root, assetId, {
      kind: 'create', name: '둘째 병정', snapshot: view.snapshot, kept: {}, colors: { [from]: view.palette.find((color) => color !== from)! }
    })
    const variant = { ...target, assetId: made.assetId! }
    const row = async () => (await readCharacterTasks(variant)).stages.find(({ def }) => def.id === PARTS)!
    const session = await EditorSession.open(root, variant.assetId, PARTS)
    session.close()
    const stage = session.stage
    const confirmed = (await stage.latestVersion())!
    const draft = await stage.readDraft()
    const file = join(stage.dir, 'draft.json')
    expect(JSON.parse(await readFile(file, 'utf8'))).toMatchObject({ origin: { inputs: confirmed.inputs } })
    expect((await row()).state).toBe('confirmed')

    // 이전 편집기는 관절 확정판 대신 손질만 inputs에 기록했다.
    const origin = draft.origin!
    await stage.replaceDraft(draft.document, 'human', { ...origin, inputs: [origin.pose!.touch] }, draft)
    const original = await readFile(file, 'utf8')
    expect((await row()).state).toBe('confirmed')
    const reopened = await EditorSession.open(root, variant.assetId, PARTS)
    reopened.close()
    expect((await stage.readDraft()).origin?.inputs).toEqual(confirmed.inputs)
    expect(await readFile(file, 'utf8')).toBe(original)

    // 자세 복원은 실제로 모형과 관절 작업본을 만든다. 여기서부터는 작업본을 따라야 한다.
    const viewBeforeRestore = await readCharacterTasks(variant)
    const draftHash = viewBeforeRestore.tasks.find(({ id }) => id === 'pose')!.draftHash
    await restoreVersionAsDraft(variant, { version: confirmed.version, draftHash })
    const joints = new StageStore<PixelDocument>(stage.asset, JOINTS)
    const joint = await joints.readDraft()
    await joints.replaceDraft(moveJoint(joint.document, 'arm_r_lo', 1), 'human', joint.origin!, joint)
    expect((await row()).confirmWhy).toContain('앞 작업본이 바뀌었습니다')
  })

  async function setGuides(parts: StageStore<PixelDocument>, touch: InputRef, groups: PartGuides['groups']) {
    const draft = await parts.readDraft()
    const layer = rigLayer(draft.document)!
    const directionSet = parts.asset.meta.directionSet
    const guides: PartGuides = { v: 1, touch, width: draft.document.width, height: draft.document.height,
      direction: draft.document.directions?.base ?? (directionSet ? DIRECTION_SETS[directionSet].bases[0] : 'e'),
      bodyPlan: null, groups }
    await parts.replaceDraft(withRig(draft.document, { ...layer, guides }), 'human', draft.origin!, draft)
  }

  const fullHead: PartGuides['groups'] = [{ id: 'g1', parts: ['head'],
    shapes: [{ kind: 'rect', center: { x: 31.5, y: 31.5 }, width: 64, height: 64 }] }]

  it('울타리를 적용하기 전에는 확정을 막고 다시 자르기를 첫 일로 보여 준다', async () => {
    const { target, parts, ref, current, confirm } = await preparedPose()
    await confirm()
    const original = await parts.readVersion(1)
    expect(original.guideRule).toBeUndefined()
    expect(original.appliedGuideHash).toBeUndefined()
    await setGuides(parts, ref, fullHead)
    const pending = (await readCharacterTasks(target)).pose
    expect(pending).toMatchObject({
      guidesChanged: true, guideAction: '울타리로 다시 자르기', guideLoss: '울타리 1개',
      guideCounts: [{ id: 'g1', order: expect.any(Number), losingPixels: 0, hiddenArea: expect.any(Number) }]
    })
    expect((await current()).confirmWhy).toBe('울타리로 다시 자르기')
    await expect(confirm()).rejects.toThrow('울타리로 다시 자르기')
    await expect(preparePose(target, { kind: 'calculate', guideHash: null }, options)).rejects.toThrow('바뀌었습니다')
    await preparePose(target, { kind: 'calculate', guideHash: pending!.guideHash }, options)
    const applied = await parts.readDraft()
    expect(rigLayer(applied.document)?.guides).toEqual(pending?.guides)
    expect(applied.origin?.pose).toMatchObject({ guideRule: 1, appliedGuideHash: expect.any(String), baseline: expect.any(String) })
    expect((await readCharacterTasks(target)).pose).toMatchObject({ guidesChanged: false, guideStatus: '울타리 적용됨' })
    expect((await readCharacterTasks(target)).stages.find(({ def }) => def.id === PARTS)?.checks?.checks)
      .toEqual(expect.arrayContaining([expect.objectContaining({ id: 'guideBounds', level: 'block' })]))
    await confirm()
    const guided = await parts.readVersion(2)
    expect(guided).toMatchObject({
      baseline: applied.origin?.pose?.baseline, partCut: applied.origin?.pose?.cut,
      guideRule: 1, appliedGuideHash: applied.origin?.pose?.appliedGuideHash
    })
    await restoreVersionAsDraft(target, { version: 1, draftHash: (await current()).draftHash })
    expect(documentHash((await parts.readDraft()).document)).toBe(original.documentHash)
    expect((await readCharacterTasks(target)).pose).toMatchObject({ guidesChanged: false, guideStatus: null })
    await restoreVersionAsDraft(target, { version: 2, draftHash: (await current()).draftHash })
    expect((await parts.readDraft()).origin?.pose).toMatchObject({
      guideRule: 1, appliedGuideHash: guided.appliedGuideHash, baseline: guided.baseline
    })
    expect((await readCharacterTasks(target)).pose).toMatchObject({ guidesChanged: false, guideStatus: '울타리 적용됨' })
    await setGuides(parts, ref, [])
    expect((await readCharacterTasks(target)).pose).toMatchObject({ guidesChanged: true, guideHash: null })
    await preparePose(target, { kind: 'calculate', guideHash: null }, options)
    expect(documentHash((await parts.readDraft()).document)).toBe(original.documentHash)
    expect((await readCharacterTasks(target)).pose).toMatchObject({ guidesChanged: false, guideStatus: null })
  })

  it('마지막 울타리를 지우고 다시 잘라도 전체 부위 순서를 이어받는다', async () => {
    const { asset, target, touch, modelStage, joints, parts, ref } = await preparedPose()
    const { document } = await parts.readDraft()
    const layer = rigLayer(document)!
    await parts.saveEdit({ author: 'human', reason: '전체 순서', baseHash: documentHash(document),
      changes: setPartOrder(document, layer.id, layer.parts[0].id, { before: 0, after: layer.parts.length - 1 }) })
    const order = rigSlotIds(rigLayer((await parts.readDraft()).document)!)
    const jointDoc = (await joints.readDraft()).document
    const jointLayer = rigLayer(jointDoc)!
    const skeleton = jointLayer.skeleton!
    const slots = order.map((id) => skeleton.slots!.find((slot) => slot.id === id)!)
    const unguided = await calculatePoseParts({ asset, touch, model: (await modelStage.readDraft()).document,
      joints: withRig(jointDoc, { ...jointLayer, skeleton: { ...skeleton, slots } }) }, options)
    if (unguided.kind !== 'ready') throw new Error('수동 순서로 자른 결과가 없습니다')

    await setGuides(parts, ref, fullHead)
    await preparePose(target, { kind: 'calculate' }, options)
    expect(rigSlotIds(rigLayer((await parts.readDraft()).document)!)).toEqual(order)
    await setGuides(parts, ref, [])
    await preparePose(target, { kind: 'calculate', guideHash: null }, options)
    const recut = (await parts.readDraft()).document
    expect(rigSlotIds(rigLayer(recut)!)).toEqual(order)
    expect(documentHash(recut)).toBe(documentHash(unguided.result.document))
    expect((await readCharacterTasks(target)).pose).toMatchObject({ guidesChanged: false, guideHash: null })
  })

  it('울타리로 다시 자를 때 이 컷의 부위별 z를 이어받는다', async () => {
    const { target, parts, ref } = await preparedPose()
    const { document } = await parts.readDraft()
    const layer = rigLayer(document)!
    const frame = document.frames[0].id
    await parts.saveEdit({ author: 'human', reason: '이 컷 순서', baseHash: documentHash(document),
      changes: reorderParts(document, layer.id, frame, layer.frames[frame][0].partId, layer.frames[frame].length - 1, 'frame') })
    const depth = (doc: PixelDocument) => Object.fromEntries(rigLayer(doc)!.frames[frame].map(({ partId, z }) => [partId, z]))
    const saved = depth((await parts.readDraft()).document)
    expect(Object.values(saved).some((z) => z !== 0)).toBe(true)

    await setGuides(parts, ref, fullHead)
    await preparePose(target, { kind: 'calculate' }, options)
    expect(depth((await parts.readDraft()).document)).toEqual(saved)
    await setGuides(parts, ref, [])
    await preparePose(target, { kind: 'calculate', guideHash: null }, options)
    expect(depth((await parts.readDraft()).document)).toEqual(saved)
  })

  it.each(['empty-group', 'no-owner', 'failed'] as const)('%s 뒤에도 직전 부위 작업본과 결과를 유지한다', async (kind) => {
    const { asset, target, parts, ref } = await preparedPose()
    const before = await parts.readDraft()
    const layer = rigLayer(before.document)!
    const ids = kind === 'no-owner'
      ? rigSlotIds(layer).filter((id) => !layer.parts.some((part) => part.id === id && part.role === 'fx') &&
        !layer.skeleton?.slots?.some((slot) => slot.id === id && slot.fx))
      : ['head']
    await setGuides(parts, ref, kind === 'failed' ? fullHead : [
      { id: 'blocked', parts: ids, shapes: kind === 'empty-group' ? [{ kind: 'rect', center: { x: 0, y: 0 }, width: 1, height: 1 }] : [] }
    ])
    const draftPath = join(parts.dir, 'draft.json')
    const [bytes, original, pending] = await Promise.all([
      readFile(draftPath), stageArtifactsOf(asset, PARTS, before.document), readCharacterTasks(target)
    ])
    const runOptions = kind === 'failed' ? { ...options, pythonPath: join(parts.dir, 'missing-python') } : options
    expect(await preparePose(target, { kind: 'calculate' }, runOptions)).toBe(kind === 'failed' ? '자르지 못함' : '울타리 고치기')
    expect(await readFile(draftPath)).toEqual(bytes)
    expect(await stageArtifactsOf(asset, PARTS, before.document)).toEqual(original)
    const pose = (await readCharacterTasks(target)).pose
    expect(pose?.partsPreview).toBe(pending.pose?.partsPreview)
    if (kind === 'failed') {
      expect(pose).toMatchObject({ guideStatus: '자르지 못함', guideError: /^[^\r\n]+$/ })
    } else {
      expect(pose).toMatchObject({ guideStatus: '멈춤', guideProblems: expect.arrayContaining([
        { kind, group: kind === 'no-owner' ? '' : 'blocked',
          cells: expect.arrayContaining([[expect.any(Number), expect.any(Number)]]) }
      ]) })
    }
  })

  it('확정 작업본에서 관절을 고쳐 다시 계산해도 울타리를 이어받는다', async () => {
    const { target, joints, parts, ref, confirm } = await preparedPose()
    await setGuides(parts, ref, fullHead)
    await preparePose(target, { kind: 'calculate' }, options)
    await confirm()
    const draft = await joints.readDraft()
    const moved = moveJoint(draft.document, 'arm_r_lo', 1, 0)
    const layer = rigLayer(moved)!
    const slots = layer.skeleton!.slots!.toReversed()
    await joints.replaceDraft(withRig(moved, { ...layer, skeleton: { ...layer.skeleton!, slots } }), 'human', draft.origin!, draft)
    await preparePose(target, { kind: 'calculate' }, options)
    const applied = await parts.readDraft()
    expect(rigLayer(applied.document)?.guides?.groups).toEqual(fullHead)
    expect(rigSlotIds(rigLayer(applied.document)!)).toEqual(slots.map(({ id }) => id))
    expect(applied.origin?.pose?.drafts.find(({ stageId }) => stageId === JOINTS)?.hash)
      .toBe(documentHash((await joints.readDraft()).document))
    expect((await readCharacterTasks(target)).pose).toMatchObject({ guidesChanged: false, guideStatus: '울타리 적용됨' })
  })

  it.each(['모형 편집', '새 손질에 모형 유지'])('%s 뒤 계산해도 직접 옮긴 관절을 유지한다', async (action) => {
    const { asset, target, modelStage, joints, newerTouch } = await preparedPose()
    const { document } = await joints.readDraft()
    const layer = rigLayer(document)!
    const skeleton = rigLayer(moveJoint(document, 'arm_l_lo', 1))!.skeleton!
    expect(skeleton).not.toEqual(layer.skeleton)
    const i = skeleton.bones.findIndex(({ id }) => id === 'arm_l_lo')
    await joints.saveEdit({ author: 'human', baseHash: documentHash(document), changes: [{
      type: 'value', path: ['layers', document.layers.indexOf(layer), 'skeleton', 'bones', i, 'pivot', 'x'],
      before: layer.skeleton!.bones[i].pivot.x, after: skeleton.bones[i].pivot.x
    }] })
    if (action === '새 손질에 모형 유지') {
      await newerTouch()
      const upstream = (await readCharacterTasks(target)).pose!.upstream!
      await preparePose(target, { kind: 'upstream', choice: 'keep', sourceHash: upstream.sourceHash }, options)
      await expect(access(join(asset.dir, '.pose-choices.json'))).rejects.toMatchObject({ code: 'ENOENT' })
      expect((await modelStage.readDraft()).origin?.pose).toMatchObject({ touch: upstream.latest, initialModel: null })
      const abort = new AbortController()
      await expect(preparePose(target, { kind: 'calculate' }, { ...options, signal: abort.signal, progress: (message) => {
        if (message === '부위 계산을 마쳤습니다') abort.abort(new Error('부위 계산 중단'))
      } })).rejects.toThrow('부위 계산 중단')
    } else {
      const model = await modelStage.readDraft()
      await modelStage.replaceDraft({ ...model.document, layers: model.document.layers.map((item) => ({ ...item, name: '다시 맞춘 모형' })) },
        'human', model.origin!, model)
    }
    await preparePose(target, { kind: 'calculate' }, options)
    expect(rigLayer((await joints.readDraft()).document)?.skeleton).toEqual(skeleton)
  })

  it('W132: 모형만 확정한 뒤 관절과 부위를 함께 확정하면 그 모형 판을 그대로 쓴다', async () => {
    const { asset, target, modelStage, joints, parts, current, confirm } = await preparedPose()
    // As a new character starts: the 모형 the app put down, with no 관절 or 부위 yet.
    for (const stage of [modelStage, joints, parts]) await rm(stage.dir, { recursive: true })
    await preparePose(target, { kind: 'model' }, options)
    const pose = async () => (await readCharacterTasks(target)).pose
    expect((await pose())?.status).toBe('fit')
    const model = { ...target, stageId: MANNEQUIN_STAGE }
    const hash = documentHash((await modelStage.readDraft()).document)
    const { confirmReason } = (await readCharacterTasks(target)).stages.find(({ def }) => def.id === MANNEQUIN_STAGE)!
    const first = await confirmStage(model, hash, confirmReason ? { reason: '그대로 씀', checks: confirmReason.checks } : undefined)
    expect(first.versions).toHaveLength(1)
    expect(first.confirmWhy).toBe('이미 확정한 판입니다.')
    expect((await pose())?.status).toBe('calculate')
    expect(await parts.latestVersion()).toBeNull()

    await preparePose(target, { kind: 'calculate' }, options)
    expect((await current()).confirmWhy).toBeNull()
    await confirm()
    expect(await modelStage.listVersions()).toEqual([1])
    expect((await joints.latestVersion())?.inputs).toContainEqual(versionRef(asset, await modelStage.readVersion(1)))

    // With 부위 the three stay together, as before.
    const draft = await modelStage.readDraft()
    await modelStage.replaceDraft({ ...draft.document, layers: draft.document.layers.map((item) => ({ ...item, name: '다시' })) }, 'human',
      { ...draft.origin!, startedFrom: draft.origin!.pose!.touch }, draft)
    await expect(confirmStage(model, documentHash((await modelStage.readDraft()).document))).rejects.toThrow('함께 확정합니다')
  })

  it('W4-01: 자세 확인 작업본은 옛 단계 화면에서 미리 확정을 끄고 까닭을 말하며, 자세 확인 일은 그대로 확정한다', async () => {
    const { target, current, confirm } = await preparedPose()
    const stages = (await readCharacterTasks(target)).stages
    // W132: the 모형 may go alone while the character has no 부위.
    expect(stages.find(({ def }) => def.id === MANNEQUIN_STAGE)?.confirmWhy).toBeNull()
    for (const id of [JOINTS, PARTS]) {
      expect(stages.find(({ def }) => def.id === id)?.confirmWhy).toBe('자세 확인 일에서 모형, 관절, 부위를 함께 확정합니다.')
    }
    expect((await current()).confirmWhy).toBeNull()
    await confirm()
  })

  it('W75 리뷰: 자르기 규칙이 바뀌기 전의 부위 작업본은 그대로 쓰고, 「새 규칙으로 다시 자르기」를 권한다', async () => {
    const { target, parts, current, confirm } = await preparedPose()
    const draft = await parts.readDraft()
    const { cut: _cut, ...older } = draft.origin!.pose!
    // A draft cut before the rule changed: the same inputs, no cut rule written.
    await parts.replaceDraft(draft.document, 'tool:stage', { ...draft.origin!, pose: older }, draft)
    const pose = async () => (await readCharacterTasks(target)).pose
    expect((await pose())?.status).toBe('review')
    expect((await pose())?.cutRule).toEqual({ edited: false })
    expect((await current()).confirmWhy).toBeNull()
    // 「관절과 부위 준비」 alone keeps it; only the offered button cuts again.
    expect(await preparePose(target, { kind: 'calculate' }, options)).toBe('현재 관절과 부위 작업본을 그대로 씁니다.')
    expect(await preparePose(target, { kind: 'calculate', newCut: true }, options)).toBe('관절과 부위 작업본을 준비했습니다.')
    expect((await parts.readDraft()).origin?.pose?.cut).toBeGreaterThan(0)
    expect((await pose())?.cutRule).toBeUndefined()
    expect((await pose())?.status).toBe('review')
    await confirm()
  })

  // W81jointfix: a 부위 판 confirmed before its first cut was kept (no baseline) is cut again without asking when no person
  // edited it (cutting it again from its own 관절 gives it back), and asks as before when a person did.
  it.each([['손대지 않은', false], ['손으로 고친', true]] as const)('W81jointfix: 처음 자른 기록이 없는 %s 부위 판에서 관절을 옮겨 계산', async (_, edited) => {
    const { target, joints, parts, confirm } = await preparedPose()
    await confirm()
    // As a version from before the first cut was kept: no baseline and no 부위 draft; 손으로 고친: its 부위 order moved.
    const version = (await parts.latestVersion())!
    const file = join(parts.dir, 'versions', `v${version.version}.json`)
    const { baseline: _baseline, ...older } = JSON.parse(await readFile(file, 'utf8'))
    if (edited) {
      const rig = rigLayer(version.document)!
      const changes = setPartOrder(version.document, rig.id, rig.parts[0].id, { before: 0, after: rig.parts.length - 1 })
      older.document = changes.filter(isValueChange).reduce((doc, change) => applyValueChange(doc, change, 'forward'), version.document)
      older.documentHash = documentHash(older.document)
    }
    await writeFile(file, JSON.stringify(older))
    await parts.archiveDraft(await parts.readDraft())
    const draft = await joints.readDraft()
    await joints.replaceDraft(moveJoint(draft.document, 'arm_r_lo', 1, 0), 'human', draft.origin!, draft)
    await preparePose(target, { kind: 'calculate' }, options)
    const pose = (await readCharacterTasks(target)).pose!
    if (edited) {
      expect(pose.recut).toMatchObject({ kind: 'choice', hidden: null })
      expect(await parts.hasDraft()).toBe(false)
    } else {
      expect(pose.recut).toBeNull()
      expect((await parts.readDraft()).origin?.pose?.drafts.find(({ stageId }) => stageId === JOINTS)?.hash)
        .toBe(documentHash((await joints.readDraft()).document))
    }
  })

  it('W75 리뷰: 손으로 고친 옛 규칙 작업본은 고친 것이 있다고 알린다', async () => {
    const { target, parts } = await preparedPose()
    const draft = await parts.readDraft()
    const { cut: _cut, ...older } = draft.origin!.pose!
    const layer = rigLayer(draft.document)!
    await parts.replaceDraft(withRig(draft.document, { ...layer, moves: [{ part: layer.parts[0].id, cells: [[0, 0]] }] }), 'human', { ...draft.origin!, pose: older }, draft)
    expect((await readCharacterTasks(target)).pose?.cutRule).toEqual({ edited: true })
  })

  it('W75real2-02: 다시 자르기 비교 그림은 부위 색이라, 합친 그림이 같아도 부위가 바뀐 칸이 보인다', async () => {
    const { asset, parts } = await preparedPose()
    const { document } = await parts.readDraft()
    const layer = rigLayer(document)!
    const owners = await ownerNames(document, asset.blobs)
    const to = layer.parts.at(-1)!.id
    const at = owners.findIndex((from) => from && from !== to)
    const cells = [{ x: at % document.width, y: Math.floor(at / document.width), from: owners[at]! }]
    const edits = await moveCells(document, { blobs: asset.blobs }, layer.id, document.frames[0].id, to, cells)
    const moved = edits.filter(isValueChange).reduce((doc, change) => applyValueChange(doc, change, 'forward'), document)
    const picture = async (url: string) => decodePng(Buffer.from(url.replace(/^data:image\/png;base64,/, ''), 'base64'))
    const differ = async (a: string, b: string) => changedCells(await picture(a), await picture(b)).length
    expect(await differ(await preview(asset, document), await preview(asset, moved))).toBe(0)
    expect(await differ(await partColorPreview(asset, document), await partColorPreview(asset, moved))).toBeGreaterThan(0)
  })

  it('W75recut2 리뷰 3: 비교 그림의 부위 색은 부위 순서나 개수가 아니라 부위 ID로 정한다', async () => {
    const { asset, parts } = await preparedPose()
    const { document } = await parts.readDraft()
    const layer = rigLayer(document)!
    // The same cut listing more parts with no cells (effect parts the other cut left out), past the guide palette where a
    // part's colour follows the part count: no cell changes part.
    const extra = Array.from({ length: 12 }, (_, i) => ({ ...layer.parts[0], id: `spark_${i}`, name: `불꽃 ${i}` }))
    const reordered = withRig(document, { ...layer, parts: [...layer.parts, ...extra] })
    const picture = async (url: string) => decodePng(Buffer.from(url.replace(/^data:image\/png;base64,/, ''), 'base64'))
    const differ = async (a: string, b: string) => changedCells(await picture(a), await picture(b)).length
    expect(await differ(await preview(asset, document), await preview(asset, reordered))).toBe(0)
    const ids = partColorIds(document, reordered)
    expect(await differ(await partColorPreview(asset, document, ids), await partColorPreview(asset, reordered, ids))).toBe(0)
  })

  /** A confirmed pose whose parts were cut before the rule changed, as the first 다시 써 보기's 물개 and 쥐. */
  async function confirmedOldCut() {
    const prepared = await preparedPose()
    await prepared.confirm()
    const draft = await prepared.parts.readDraft()
    const { cut: _cut, ...older } = draft.origin!.pose!
    await prepared.parts.alignOriginInLock(draft, { ...draft.origin!, pose: older })
    return prepared
  }

  it('W75real2-01: 확정한 옛 규칙 자세에도 「새 규칙으로 다시 자르기」를 권하고, 누르면 확정한 판은 두고 새 작업본에서 다시 자른다', async () => {
    const { target, parts } = await confirmedOldCut()
    const pose = async () => (await readCharacterTasks(target)).pose
    expect((await pose())?.status).toBe('confirmed')
    expect((await pose())?.cutRule).toEqual({ edited: false })
    expect(await preparePose(target, { kind: 'calculate', newCut: true }, options)).toBe('관절과 부위 작업본을 준비했습니다.')
    expect((await parts.readDraft()).origin?.pose?.cut).toBeGreaterThan(0)
    expect(await parts.listVersions()).toEqual([1])
    // This 사람형 cuts the same under both rules, so it stays the confirmed version; a different cut is a draft to review.
    expect((await pose())?.status).toBe('confirmed')
    expect((await pose())?.cutRule).toBeUndefined()
  })

  it.each([false, true])('기준 없는 최신 옛 확정 판을 복원하면 손수정 손실을 묻는다 (복원 뒤 편집 %s)', async (editAfterRestore) => {
    const { target, parts, current, confirm, checkRun } = await preparedPose()
    const movePivot = async () => {
      const { document } = await parts.readDraft()
      const layer = rigLayer(document)!
      const part = layer.parts[0]
      await parts.saveEdit({ author: 'human', reason: '피벗 옮기기', baseHash: documentHash(document),
        changes: setPartPoint(document, layer.id, part.id, 'pivot', {
          before: part.pivot, after: { x: part.pivot.x + 1, y: part.pivot.y }, keepDrawn: true
        }) })
    }
    await movePivot()
    const edited = await parts.readDraft()
    const { cut: _cut, baseline: _baseline, ...older } = edited.origin!.pose!
    await parts.alignOriginInLock(edited, { ...edited.origin!, pose: older })
    await runPixelStage(await checkRun(parts), await tempDir())
    await confirm()
    const confirmed = await parts.readVersion(1)
    expect(confirmed.baseline).toBeUndefined()
    await restoreVersionAsDraft(target, { version: 1, draftHash: (await current()).draftHash })
    if (editAfterRestore) await movePivot()
    const restored = await parts.readDraft()
    const view = async () => (await readCharacterTasks(target)).pose!

    await preparePose(target, { kind: 'calculate', newCut: true }, options)
    const ask = (await view()).recut
    expect(ask).toMatchObject({ kind: 'choice', hidden: null })
    expect(await parts.readDraft()).toEqual(restored)
    await preparePose(target, { kind: 'calculate', decision: { kind: 'cancel', sourceHash: ask!.sourceHash } }, options)
    expect(await parts.readDraft()).toEqual(restored)
    expect((await view()).cutRule).toEqual({ edited: true })

    await preparePose(target, { kind: 'calculate', newCut: true }, options)
    await preparePose(target, { kind: 'calculate', decision: { kind: 'fresh', sourceHash: (await view()).recut!.sourceHash } }, options)
    expect((await parts.readDraft()).origin?.pose?.baseline).toBeDefined()
    expect(await parts.readVersion(1)).toEqual(confirmed)
  })

  it('W75real2-01: 「모형보다 넓은 부위」를 하지 않은 옛 검사 기록은 다시 검사를 기다리고, 까닭으로 넘기지 않는다', async () => {
    const { target, asset, parts, checkRun } = await confirmedOldCut()
    const { document } = await parts.readDraft()
    const file = join(parts.dir, 'checks', `${documentHash(document)}.json`)
    const saved = JSON.parse(await readFile(file, 'utf8')) as { checks: { id: string }[] }
    await writeFile(file, JSON.stringify({ ...saved, checks: saved.checks.filter(({ id }) => id !== 'partReach') }))
    const row = async () => (await readCharacterTasks(target)).stages.find(({ def }) => def.id === PARTS)!
    const waiting = (await row()).checks?.checks.find(({ id }) => id === 'partReach')
    expect(waiting).toMatchObject({ ok: false, level: 'block', amount: '다시 검사 필요' })
    expect((await row()).confirmReason).toBeUndefined()
    await runPixelStage(await checkRun(parts), await tempDir())
    expect((await row()).checks?.checks.find(({ id }) => id === 'partReach')?.amount).not.toBe('다시 검사 필요')
    expect(asset.meta.assetId).toBeTruthy()
  })

  it('W75real2-01: 확정한 판에는 막는 부위 검사가 걸려도 「확정 까닭」을 묻지 않는다', async () => {
    const { target, parts } = await confirmedOldCut()
    const { document } = await parts.readDraft()
    const file = join(parts.dir, 'checks', `${documentHash(document)}.json`)
    const saved = JSON.parse(await readFile(file, 'utf8')) as { checks: { id: string; ok: boolean }[] }
    await writeFile(file, JSON.stringify({ ...saved, checks: saved.checks.map((check) => check.id === 'partReach' ? { ...check, ok: false } : check) }))
    const stage = (await readCharacterTasks(target)).stages.find(({ def }) => def.id === PARTS)!
    expect(stage.state).toBe('confirmed')
    expect(stage.checks?.checks.find(({ id }) => id === 'partReach')?.ok).toBe(false)
    expect(stage.confirmReason).toBeUndefined()
  })

  it('자세 일을 확정하기 전에 편집한 부위를 다시 검사한다', async () => {
    const { parts, current, confirm, checkRun } = await preparedPose()
    const draft = await parts.readDraft()
    await parts.replaceDraft(withRig(draft.document, { ...rigLayer(draft.document)!, name: '직접 고친 부위' }), 'human', draft.origin!, draft)
    expect((await current()).confirmHash).toBeNull()
    await runPixelStage(await checkRun(parts), await tempDir())
    expect((await current()).confirmWhy).toBeNull()
    await confirm()
  })

  it('확정 뒤 부위를 검사할 때 앞 작업본을 참조하지 않고 기존 화면에서 확정할 수 있다', async () => {
    const { target, modelStage, parts, confirm, checkRun } = await preparedPose()
    const committed = await confirm()
    const model = await modelStage.readDraft()
    const edited = { ...model.document, layers: model.document.layers.map((layer) => ({ ...layer, name: '다른 모형 작업' })) }
    await modelStage.replaceDraft(edited, 'human', model.origin!, model)
    const check = await checkRun(parts)
    expect(check.pose).toBeUndefined()
    expect(check.inputs).toEqual([committed.versions[1]])
    const draft = await parts.readDraft()
    const draw = await prepareStageRun({
      target: { ...target, stageId: PARTS }, worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
      task: { kind: 'stage', rig: { job: 'draw-hidden', parts: [rigLayer(draft.document)!.parts[0].id] } },
      seenDraftHash: documentHash(draft.document)
    }, options)
    expect(draw.pose).toBeUndefined()
    expect(draw.inputs).toEqual([committed.versions[1]])
    expect((await setupInputs(draw)).joints).toEqual((await new StageStore<PixelDocument>(parts.asset, JOINTS).readVersion(1)).document)
    await confirmStage({ ...target, stageId: MANNEQUIN_STAGE }, documentHash((await modelStage.readDraft()).document))
    expect(await modelStage.listVersions()).toEqual([1, 2])
  })

  it('B5 몸 다시 맞추기 미리보기는 기존 세 선택지를 남기고 받기 전에는 저장하지 않는다', async () => {
    const { asset, target, touch, modelStage, joints, parts, ref, confirm, newerTouch } = await preparedPose()
    await new StageStore<PixelDocument>(asset, PIXEL).createDraft(touch, 'human')
    await confirm()
    const choices = join(asset.dir, '.pose-choices.json')
    const stages = [modelStage, joints, parts]
    const saved = () => Promise.all(stages.map(async (stage) => ({ draft: await stage.readDraft(), versions: await stage.listVersions() })))
    const before = await saved()
    const next = await newerTouch()
    const tasks = await readCharacterTasks(target)
    const upstream = tasks.pose!.upstream!
    expect(upstream).toMatchObject({ used: ref, asking: true, latest: { version: 2 } })
    expect(tasks.pose?.status).toBe('confirmed')
    const blobs = await readdir(asset.blobs.dir)
    expect(await previewPoseKeep(target, upstream.sourceHash, options)).toMatchObject({ picture: expect.stringMatching(/^data:image\/png;base64,/) })
    expect(await readdir(asset.blobs.dir)).toEqual(blobs)
    expect(await saved()).toEqual(before)
    await expect(access(choices)).rejects.toMatchObject({ code: 'ENOENT' })
    expect((await readCharacterTasks(target)).pose?.upstream).toEqual(upstream)
    await preparePose(target, { kind: 'upstream', choice: 'keep', sourceHash: upstream.sourceHash }, options)
    expect((await modelStage.readDraft()).origin?.pose?.touch).toEqual(versionRef(asset, next))
    expect(await modelStage.listVersions()).toEqual([1])
    expect((await modelStage.readVersion(1)).inputs).toEqual([ref])
    expect(await joints.readDraft()).toEqual(before[1].draft)
    expect(await parts.readDraft()).toEqual(before[2].draft)
    await expect(previewPoseKeep(target, upstream.sourceHash)).rejects.toThrow('바뀌었습니다')
  })

  it('B5 미리보기 중 04를 다시 확정하면 그 미리보기로 받을 수 없다', async () => {
    const { asset, target, touch, modelStage, joints, parts, confirm, newerTouch } = await preparedPose()
    await confirm()
    await newerTouch()
    const before = await Promise.all([modelStage, joints, parts].map((stage) => stage.readDraft()))
    const upstream = (await readCharacterTasks(target)).pose!.upstream!
    expect(await previewPoseKeep(target, upstream.sourceHash, options)).toHaveProperty('picture')
    const source = new StageStore<PixelDocument>(asset, TOUCH)
    const second = await source.readDraft()
    await source.replaceDraft({ ...touch, palette: [...touch.palette, '#008000'] }, 'human', second.origin!, second)
    expect((await source.commitVersion('human')).version).toBe(3)
    await expect(preparePose(target, { kind: 'upstream', choice: 'keep', sourceHash: upstream.sourceHash }, options)).rejects.toThrow('바뀌었습니다')
    expect(await Promise.all([modelStage, joints, parts].map((stage) => stage.readDraft()))).toEqual(before)
    expect((await readCharacterTasks(target)).pose!.upstream?.latest.version).toBe(3)
  })

  it('B5 새 팔레트에 없는 손수정 칠을 받기 전에 알리고 처음부터 맞출 수 있다', async () => {
    const { asset, target, parts, modelStage, confirm, newerTouch, checkRun } = await preparedPose()
    const draft = await parts.readDraft()
    const [spot] = await coveredPaint(draft.document, asset.blobs)
    expect(spot).toBeDefined()
    const edits = await paintShape(draft.document, { blobs: asset.blobs }, rigLayer(draft.document)!.id, spot.place.shapeId,
      [{ x: spot.x, y: spot.y, before: spot.before, after: '#ff00ff' }], { mode: 'setup' })
    const document = edits.filter(isValueChange).reduce((doc, edit) => applyValueChange(doc, edit, 'forward'), draft.document)
    const painted = await parts.replaceDraft(document, 'human', draft.origin!, draft)
    await runPixelStage(await checkRun(parts), await tempDir())
    await confirm()
    const confirmed = await parts.readVersion(1)
    const latest = await newerTouch()
    const upstream = (await readCharacterTasks(target)).pose!.upstream!
    const model = await modelStage.readDraft()
    expect(await previewPoseKeep(target, upstream.sourceHash, options)).toEqual({ blockedWhy: '손수정 칠을 새 손질에 옮길 수 없습니다.' })
    expect(await modelStage.readDraft()).toEqual(model)
    expect((await parts.readDraft()).document).toEqual(painted.document)
    await preparePose(target, { kind: 'upstream', choice: 'fresh', sourceHash: upstream.sourceHash }, options)
    expect((await modelStage.readDraft()).origin?.pose).toMatchObject({ fresh: true, touch: versionRef(asset, latest) })
    expect(await parts.readVersion(1)).toEqual(confirmed)
  })

  it.each(['방향', '몸 틀'])('B5 울타리의 %s이 다르면 미리보기에서 사유를 보여 준다', async (part) => {
    const { target, parts, ref, confirm, newerTouch } = await preparedPose()
    await confirm()
    await setGuides(parts, ref, fullHead)
    const draft = await parts.readDraft()
    const layer = rigLayer(draft.document)!
    const guides = part === '방향' ? { ...layer.guides!, direction: 'n' as const }
      : { ...layer.guides!, bodyPlan: { template: 'humanoid', templateVersion: 999 } }
    await parts.replaceDraft(withRig(draft.document, { ...layer, guides }), 'human', draft.origin!, draft)
    await newerTouch()
    const upstream = (await readCharacterTasks(target)).pose!.upstream!
    expect(await previewPoseKeep(target, upstream.sourceHash, options)).toEqual({ blockedWhy: `울타리의 ${part}이 달라 이어 쓸 수 없습니다.` })
  })

  it('B5는 크기가 바뀐 손질에 편집한 몸을 옮길 수 없으면 처음부터 맞추는 길을 연다', async () => {
    const { asset, target, touch, modelStage, ref, confirm } = await preparedPose()
    await confirm()
    const source = new StageStore<PixelDocument>(asset, TOUCH)
    const document = { ...touch, width: 80 }
    await source.replaceDraft(document, 'human', { inputs: [], startedFrom: ref }, await source.readDraft())
    const latest = await source.commitVersion('human')
    const upstream = (await readCharacterTasks(target)).pose!.upstream!
    const before = await modelStage.readDraft()
    await expect(previewPoseKeep(target, upstream.sourceHash)).resolves.toMatchObject({ blockedWhy: expect.stringContaining('크기가 달라') })
    expect(await modelStage.readDraft()).toEqual(before)
    await expect(preparePose(target, { kind: 'upstream', choice: 'keep', sourceHash: upstream.sourceHash }, options)).rejects.toThrow('크기가 달라')
    await preparePose(target, { kind: 'upstream', choice: 'fresh', sourceHash: upstream.sourceHash }, options)
    const draft = await modelStage.readDraft()
    expect(draft.document.width).toBe(80)
    expect(draft.origin?.pose).toMatchObject({ fresh: true, touch: versionRef(asset, latest) })
    expect((await modelStage.readVersion(1)).inputs).toEqual([ref])
  })

  it('최신이 아님을 알리며 이전 손질 판으로 자세 작업을 계산하고 확정한다', async () => {
    const { target, modelStage, ref, current, confirm, newerTouch } = await preparedPose()
    const model = await modelStage.readDraft()
    await modelStage.replaceDraft({ ...model.document, layers: model.document.layers.map((layer) => ({ ...layer, name: '이전 손질 작업' })) },
      'human', model.origin!, model)
    await newerTouch()
    const ask = (await readCharacterTasks(target)).pose!.upstream!
    await preparePose(target, { kind: 'upstream', choice: 'previous', sourceHash: ask.sourceHash }, options)
    await preparePose(target, { kind: 'calculate' }, options)
    expect((await current()).confirmWhy).toBeNull()
    await confirm()
    expect((await modelStage.latestVersion())?.inputs).toEqual([ref])
    expect((await readCharacterTasks(target)).pose?.upstream).toMatchObject({ used: ref, asking: false, latest: { version: 2 } })
  })

  it('이전 자세를 복원할 때 함께 작업 중이던 관절도 확인하고 당시의 모형과 관절을 가져온다', async () => {
    const { target, modelStage, joints, parts, ref, current, confirm, newerTouch } = await preparedPose()
    await confirm()
    const old = await Promise.all([modelStage, joints, parts].map((stage) => stage.readVersion(1)))
    await newerTouch()
    const upstream = (await readCharacterTasks(target)).pose!.upstream!
    await preparePose(target, { kind: 'upstream', choice: 'keep', sourceHash: upstream.sourceHash }, options)
    await preparePose(target, { kind: 'calculate' }, options)
    await confirm()
    const before = await current()
    const draft = await joints.readDraft()
    await joints.replaceDraft(withRig(draft.document, { ...rigLayer(draft.document)!, name: '다른 관절 작업' }), 'human', draft.origin!, draft)
    await expect(restoreVersionAsDraft(target, { version: 1, draftHash: before.draftHash })).rejects.toThrow('작업본이 바뀌었습니다')
    await restoreVersionAsDraft(target, { version: 1, draftHash: (await current()).draftHash })
    for (const [i, stage] of [modelStage, joints, parts].entries()) {
      expect((await stage.readDraft()).document).toEqual(old[i].document)
    }
    expect((await readCharacterTasks(target)).pose?.upstream).toMatchObject({ used: ref, asking: false, latest: { version: 2 } })
    expect((await current()).confirmWhy).toBeNull()
  })

  it('W75recut2 리뷰 2: 기록에서 복원한 판은 그 판의 자르기 규칙을 이어받는다', async () => {
    const { target, parts, current, confirm, newerTouch } = await preparedPose()
    // 1판: 옛 규칙으로 자른 부위(규칙과 기준 결과 기록 없음).
    const draft = await parts.readDraft()
    const { cut: _cut, baseline: _baseline, ...older } = draft.origin!.pose!
    await parts.alignOriginInLock(draft, { ...draft.origin!, pose: older })
    await confirm()
    expect((await parts.readVersion(1)).partCut).toBeUndefined()
    // 2판: 새 손질에서 새 규칙으로 자른 부위.
    await newerTouch()
    const upstream = (await readCharacterTasks(target)).pose!.upstream!
    await preparePose(target, { kind: 'upstream', choice: 'keep', sourceHash: upstream.sourceHash }, options)
    await preparePose(target, { kind: 'calculate' }, options)
    // W81jointfix: no person edited these 부위, so they are cut again without the 「처음 자른 부위를 찾지 못함」 question.
    expect((await readCharacterTasks(target)).pose!.recut).toBeNull()
    await confirm()
    expect((await parts.readVersion(2)).partCut).toBeGreaterThan(0)
    await restoreVersionAsDraft(target, { version: 1, draftHash: (await current()).draftHash })
    expect((await parts.readDraft()).origin?.pose?.cut).toBeUndefined()
    expect((await readCharacterTasks(target)).pose?.cutRule).toBeDefined()
    // The restored version has no first cut on record; W81jointfix: cutting it again from its own 관절 gives it back (no
    // person edited it), so the new cut goes without asking. A version a person edited still asks (W81jointfix test).
    await preparePose(target, { kind: 'calculate', newCut: true }, options)
    expect((await readCharacterTasks(target)).pose!.recut).toBeNull()
    expect((await parts.readDraft()).origin?.pose?.cut).toBeGreaterThan(0)
    await restoreVersionAsDraft(target, { version: 2, draftHash: (await current()).draftHash })
    expect((await parts.readDraft()).origin?.pose?.cut).toBeGreaterThan(0)
    expect((await readCharacterTasks(target)).pose?.cutRule).toBeUndefined()
  })

  it.each([false, true])('편집기를 열었는지(%s)와 관계없이 처음 모형을 그대로 쓰고 계산을 다시 시도한다', async (opened) => {
    const { asset, touch } = await poseInputs()
    const target = { root: asset.lib.root, assetId: asset.meta.assetId, taskId: 'pose' as const }
    const source = new StageStore<PixelDocument>(asset, TOUCH)
    await source.createDraft(touch, 'human')
    await source.commitVersion('human')
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    if (opened) await preparePose(target, { kind: 'model' }, options)
    const initial = opened ? documentHash((await model.readDraft()).document) : null
    expect((await readCharacterTasks(target)).pose?.status).toBe('fit')
    await expect(preparePose(target, { kind: 'calculate' }, options)).rejects.toThrow()

    const abort = new AbortController()
    await expect(preparePose(target, { kind: 'calculate', useInitialModel: true }, { ...options, signal: abort.signal, progress: (message) => {
      if (message === '부위 계산을 마쳤습니다') abort.abort(new Error('부위 계산 중단'))
    } })).rejects.toThrow('부위 계산 중단')
    expect((await readCharacterTasks(target)).pose?.status).toBe('calculate')
    const accepted = documentHash((await model.readDraft()).document)
    if (initial) expect(accepted).toBe(initial)
    await preparePose(target, { kind: 'calculate' }, options)
    expect((await readCharacterTasks(target)).pose?.status).toBe('review')
    expect(documentHash((await model.readDraft()).document)).toBe(accepted)
  })

  it('세 작업본을 준비하고 부위 판을 마지막에 공개하며, 확인 뒤 바뀐 관절은 확정을 막는다', async () => {
    const { asset, model, touch } = await poseInputs()
    const target = { root: asset.lib.root, assetId: asset.meta.assetId, taskId: 'pose' as const }
    const source = new StageStore<PixelDocument>(asset, TOUCH)
    await source.createDraft(touch, 'human')
    const version = await source.commitVersion('human')
    const touchRef = versionRef(asset, version)
    const modelStage = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    await modelStage.createDraft(model, 'human', { inputs: [touchRef], startedFrom: touchRef })
    await preparePose(target, { kind: 'model' }, options)
    const abort = new AbortController()
    await expect(preparePose(target, { kind: 'calculate' }, { ...options, signal: abort.signal, progress: (message) => {
      if (message === '부위 계산을 마쳤습니다') abort.abort(new Error('부위 계산 중단'))
    } })).rejects.toThrow('부위 계산 중단')
    const joints = new StageStore<PixelDocument>(asset, JOINTS)
    const parts = new StageStore<PixelDocument>(asset, PARTS)
    expect(await joints.listVersions()).toEqual([])
    const current = async () => (await readCharacterTasks(target)).tasks.find(({ id }) => id === 'pose')!
    const saved = await joints.readDraft()
    expect(await parts.hasDraft()).toBe(false)
    await preparePose(target, { kind: 'calculate' }, options)
    expect(await joints.readDraft()).toEqual(saved)
    const first = await current()
    expect(first.confirmHash).toBeTruthy()
    const draft = await joints.readDraft()
    const edited = withRig(draft.document, { ...rigLayer(draft.document)!, name: '관절 편집' })
    await joints.replaceDraft(edited, 'human', draft.origin!, draft)
    await expect(confirmPoseTask(target, { confirmHash: first.confirmHash! })).rejects.toThrow()
    await preparePose(target, { kind: 'calculate' }, options)
    const ready = await current()
    expect(ready.confirmWhy).toBeNull()

    expect(ready.confirmHash).toBeTruthy()
    await expect(confirmPoseTask(target, { confirmHash: ready.confirmHash! }, undefined, async (point, path) => {
      if (point === 'published' && path?.includes(JOINTS)) throw new Error('공개 중단')
    })).rejects.toThrow('공개 중단')
    for (const stage of [modelStage, joints, parts]) expect(await stage.listVersions()).toEqual([])
    const committed = await confirmPoseTask(target, { confirmHash: ready.confirmHash! }, undefined, async (point, path) => {
      if (point === 'published' && path?.includes(PARTS)) throw new Error('마무리 중단')
    })
    expect(committed.message).toContain('마무리 중단')
    expect((await parts.readDraft()).origin?.startedFrom?.stageId).not.toBe(PARTS)
    expect((await current()).confirmWhy).toBe('이미 확정한 판입니다.')
    expect((await parts.readDraft()).origin?.startedFrom).toEqual(committed.versions[2])
    expect((await joints.readVersion(1)).inputs.map(({ stageId }) => stageId)).toEqual([TOUCH, MANNEQUIN_STAGE])
    expect((await parts.readVersion(1)).inputs.map(({ stageId }) => stageId)).toEqual([JOINTS])
    expect((await current()).confirmWhy).toBe('이미 확정한 판입니다.')
    await source.replaceDraft({ ...touch, palette: touch.palette.filter((color) => color !== '#ff00ff') }, 'human', { inputs: [], startedFrom: touchRef }, await source.readDraft())
    await source.commitVersion('human')
    const upstream = (await readCharacterTasks(target)).pose!.upstream!
    expect(upstream).toMatchObject({ asking: true, used: touchRef, latest: { version: 2 } })
    await preparePose(target, { kind: 'upstream', choice: 'previous', sourceHash: upstream.sourceHash }, options)
    expect((await readCharacterTasks(target)).pose!.upstream).toMatchObject({ asking: false, used: touchRef })
    await preparePose(target, { kind: 'upstream', choice: 'keep', sourceHash: upstream.sourceHash }, options)
    expect((await readCharacterTasks(target)).pose!.upstream).toBeNull()
    await preparePose(target, { kind: 'calculate' }, options)
    expect((await current()).confirmHash).toBeTruthy()
    expect(await parts.listVersions()).toHaveLength(1)

    const second = await source.latestVersion()
    await source.replaceDraft(touch, 'human', { inputs: [], startedFrom: versionRef(asset, second!) }, await source.readDraft())
    await source.commitVersion('human')
    const refresh = (await readCharacterTasks(target)).pose!.upstream!
    await preparePose(target, { kind: 'upstream', choice: 'fresh', sourceHash: refresh.sourceHash }, options)
    expect((await readCharacterTasks(target)).pose?.status).toBe('fit')
    await preparePose(target, { kind: 'calculate', useInitialModel: true }, options)
    expect((await readCharacterTasks(target)).pose?.status).toBe('review')
  })
})
