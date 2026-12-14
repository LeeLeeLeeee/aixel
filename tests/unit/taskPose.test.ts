import { describe, expect, it } from 'vitest'
import { applyValueChange, isValueChange } from '../../src/core/edits'
import type { PixelDocument, RigBone, RigPartLayer } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { hiddenCells, moveCells, paintShape, setPartPoint } from '../../src/core/methods/pixel/rigChanges'
import { partOwners } from '../../src/core/methods/pixel/rigOverlay'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { MANNEQUIN_STAGE } from '../../src/shared/mannequin'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter, JOINTS, PARTS, TOUCH } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { pixelDocument, preview } from '../../src/core/stages/pictures'
import { preparePose, confirmPoseTask } from '../../src/core/stages/poseTaskWork'
import { rigLayer } from '../../src/core/stages/rigStages'
import { confirmStage, versionRef } from '../../src/core/stages/state'
import { calculatePoseJoints, calculatePoseParts } from '../../src/core/stages/taskPose'
import { colorsOf } from '../fixtures/rigCharacter'
import { tempLibrary } from './helpers'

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
})

describe.skipIf(!pythonPath)('자세 확인 일', { timeout: 60_000 }, () => {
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
    await expect(confirmStage({ ...target, stageId: MANNEQUIN_STAGE }, documentHash((await modelStage.readDraft()).document))).rejects.toThrow('자세 확인')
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
