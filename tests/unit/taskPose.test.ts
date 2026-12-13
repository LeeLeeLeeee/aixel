import { describe, expect, it } from 'vitest'
import { applyValueChange, isValueChange } from '../../src/core/edits'
import { guideImage, initialFit } from '../../src/core/methods/pixel/mannequin'
import { hiddenCells, paintShape } from '../../src/core/methods/pixel/rigChanges'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createCharacter, JOINTS, PARTS } from '../../src/core/stages/character'
import { pixelDocument } from '../../src/core/stages/pictures'
import { rigLayer } from '../../src/core/stages/rigStages'
import { calculatePoseJoints, calculatePoseParts } from '../../src/core/stages/taskPose'
import { colorsOf } from '../fixtures/rigCharacter'
import { tempLibrary } from './helpers'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { pythonPath }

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

  it('가려진 칸에 대한 선택을 먼저 묻고, 유지·새로 자르기·취소와 오래된 선택을 구별한다', async () => {
    const inputs = await poseInputs()
    const { document: joints } = await calculatePoseJoints(inputs, options)
    const source = { ...inputs, joints }
    const first = await calculatePoseParts(source, options)
    if (first.kind !== 'ready') throw new Error('첫 재단 결과가 없습니다')
    const baseline = first.result.document
    const layer = rigLayer(baseline)!
    const frame = baseline.frames[0].id
    const context = { blobs: inputs.asset.blobs }
    const spots = []
    for (const place of layer.frames[frame]) {
      const hidden = await hiddenCells(baseline, context, layer, frame, place.shapeId)
      const shape = layer.shapes.find(({ id }) => id === place.shapeId)!
      const image = decodePng(await context.blobs.get(shape.image))
      for (const cell of hidden) {
        const [x, y] = cell.split(',').map(Number)
        const before = pixelAt(image, x, y)
        if (before && place.x + x >= 0 && place.y + y >= 0 && place.x + x < baseline.width && place.y + y < baseline.height) {
          spots.push({ place, x, y, before })
        }
      }
    }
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
      kind: 'conflict', previous: document, cut: raw.result.document,
      unkept: [{ partId: edits[0].place.partId, after: '#ff00ff' }]
    })
  })
})
