import { copyFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { actBodyPlan, openBodyPlan, startBodyPlan } from '../../src/core/bodyPlanLibrary'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { modelFolderJson, modelJointGaps, skeletonFromModel } from '../../src/core/methods/pixel/mannequinRig'
import { parsePixelDocument, type PixelDocument } from '../../src/core/methods/pixel/document'
import { partLabel } from '../../src/core/methods/pixel/rigNames'
import { blankImage, encodePng, setPixel, type Rgba } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, listStages, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { modelOverlapCheck, rigLayer } from '../../src/core/stages/rigStages'
import { versionRef } from '../../src/core/stages/state'
import { EditorSession } from '../../src/main/editorService'
import * as mannequinModel from '../../src/shared/mannequinModel'
import { opaqueBox } from '../../src/shared/mannequinHandles'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import type { RunStartRequest } from '../../src/shared/runs'
import { PIXEL_CHARACTER_BASE, type StageTarget, type StageView } from '../../src/shared/stages'
import { tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const TOUCH = PIXEL_CHARACTER_BASE[3]
const pythonPath = process.env.AIXEL_TEST_PYTHON
const script: RunStartRequest['worker'] = { type: 'app', job: 'script', name: '관절' }
const SIDE = { azimuth: 270, elevation: 0 }
/** Arms and legs apart so the far limbs show beside the near ones in a side view. */
const STRIDE = { 'arm_l_up.raise': 25, 'arm_r_up.raise': -25, 'leg_l_up.raise': 20, 'leg_r_up.raise': -20, 'leg_l_lo.bend': 15, 'leg_r_lo.bend': 15 }

function box(): Rgba {
  const image = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  return image
}

function biped(rest = STRIDE): MannequinFit {
  return { ...initialFit('humanoid', SIDE, box()), rest }
}

/** The model's own guide as the 04 picture: every painted cell is one part's colour (no outline). */
function modelPicture(fit: MannequinFit): Rgba {
  return guideImage(fit, fit.rest, 64, 64, { joints: false })
}

const hash = (view: StageView): string => {
  if (!view.draft) throw new Error('작업본이 없습니다')
  return view.draft.documentHash
}

describe('모형에서 05·06 (M10c)', () => {
  it('옆모습 투영으로 뼈, IK, 끝 칸, 가까운 쪽, 앞뒤 순서를 채운다', () => {
    const fit = biped()
    const sk = skeletonFromModel(fit, 'biped', modelPicture(fit))
    expect(sk.bones.map((b) => b.id)).toEqual(['pelvis', 'torso', 'neck', 'head', 'arm_l_up', 'arm_r_up', 'arm_l_lo', 'arm_r_lo', 'hand_l', 'hand_r', 'leg_l_up', 'leg_r_up', 'leg_l_lo', 'leg_r_lo', 'foot_l', 'foot_r'])
    // Facing e (right): the camera sees the right side.
    const side = Object.fromEntries(sk.bones.map((b) => [b.id, b.side]))
    expect(side).toMatchObject({ torso: 'centre', head: 'centre', arm_r_up: 'near', hand_r: 'near', arm_l_lo: 'far', foot_l: 'far', leg_r_lo: 'near' })
    expect(Object.keys(sk.ik)).toEqual(['arm_l', 'arm_r', 'leg_l', 'leg_r'])
    // A knee bends to the front (right on screen, + side), an elbow to the back.
    expect(sk.ik.leg_r.bend).toBe(1)
    expect(sk.ik.arm_r.bend).toBe(-1)
    expect(sk.ik.leg_l.end).toEqual(sk.bones.find((b) => b.id === 'foot_l')!.pivot)
    expect(Object.keys(sk.tips).sort()).toEqual(['foot_l', 'foot_r', 'hand_l', 'hand_r', 'head'])
    const order = sk.slots!.map((s) => s.id)
    expect(order.indexOf('arm_l_up')).toBeLessThan(order.indexOf('torso'))
    expect(order.indexOf('torso')).toBeLessThan(order.indexOf('arm_r_up'))
    expect(order.indexOf('leg_l_up')).toBeLessThan(order.indexOf('leg_r_up'))
    expect(modelJointGaps(sk, fit)).toEqual([])
    const moved = { ...sk, bones: sk.bones.map((b) => b.id === 'hand_r' ? { ...b, pivot: { x: b.pivot.x + 5, y: b.pivot.y } } : b) }
    expect(modelJointGaps(moved, fit)).toEqual([{ id: 'hand_r', label: '오른 손', cells: 5 }])
  })

  it('네발은 주둥이를 머리 슬롯에 넣고, 정면에서는 좌우가 가운데가 된다', () => {
    const fit: MannequinFit = { ...initialFit('quadruped', SIDE, box()), rest: {} }
    const sk = skeletonFromModel(fit, 'quadruped', modelPicture(fit))
    expect(sk.bones.find((b) => b.id === 'muzzle')?.partId).toBe('head')
    expect(sk.slots!.find((s) => s.id === 'head')?.bones).toEqual(['head', 'muzzle'])
    expect(sk.bones.find((b) => b.id === 'hl_r_thigh')?.side).toBe('near')
    const front = skeletonFromModel({ ...fit, view: { azimuth: 0, elevation: 0 } }, 'quadruped', modelPicture(fit))
    expect(front.bones.find((b) => b.id === 'fl_l_up')?.side).toBe('centre')
  })

  it.each([
    { example: 'fish', name: '물고기', points: [
      { kind: 'pivot', name: 'fin_l', label: '왼 가슴지느러미 뿌리' },
      { kind: 'tip', name: 'fin_r', label: '오른 가슴지느러미 끝' }
    ] },
    { example: 'seal', name: '물개', points: [
      { kind: 'end', name: 'flip_l', from: 'flip_l_lo', label: '왼 앞 지느러미 아래 끝' },
      { kind: 'end', name: 'flip_r', from: 'flip_r_lo', label: '오른 앞 지느러미 아래 끝' }
    ] }
  ])('$name 관절 이름을 작업본과 확정 판의 모형에서 읽는다', async ({ example, name, points }) => {
    const lib = await tempLibrary()
    let id = example
    if (example === 'seal') {
      id = await startBodyPlan(lib, { example }, name)
      await actBodyPlan(lib, id, { type: 'confirm', hash: (await openBodyPlan(lib, id)).hash })
    }
    const { asset } = await createCharacter(lib.root, { name, request: name, gameId: null, mannequin: true, bodyPlan: { id, version: 1 } })
    const picture = box()
    const fit = initialFit(id, SIDE, picture)
    const document = pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(picture), 'png'))
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    const joints = new StageStore<PixelDocument>(asset, '05-joints')
    const layer = { id: 'rig', name: '부위', kind: 'rig-part' as const, visible: true, parts: [], shapes: [], frames: {} }
    await touch.createDraft(document, 'human')
    const touchRef = versionRef(asset, await touch.commitVersion('human'))
    const modelDraft = await model.createDraft({ ...document, layers: [...document.layers, { ...layer, mannequin: fit }] },
      'human', { inputs: [touchRef], startedFrom: touchRef })
    const skeleton = skeletonFromModel(fit, 'custom', picture)
    await joints.createDraft({ ...document, layers: [...document.layers, { ...layer, skeleton }] }, 'human', {
      inputs: [touchRef], startedFrom: touchRef,
      pose: { touch: touchRef, drafts: [{ stageId: MANNEQUIN_STAGE, hash: documentHash(modelDraft.document) }] }
    })
    const checkNames = async () => {
      const editor = await EditorSession.open(lib.root, asset.meta.assetId, '05-joints')
      const joints = (await editor.view()).rig?.joints
      for (const point of points) {
        expect(joints?.find(({ kind, name }) => kind === point.kind && name === point.name)).toMatchObject(point)
      }
    }
    await checkNames()
    const modelRef = versionRef(asset, await model.commitVersion('human'))
    await joints.commitVersion('human', [touchRef, modelRef])
    await joints.archiveDraft(await joints.readDraft())
    await checkNames()
  })

  it('l, r 부위 이름을 왼, 오른으로 읽고, side가 있는 뼈대는 형식 판 4로 저장한다', () => {
    expect(partLabel('arm_l_up')).toBe('왼 위팔')
    expect(partLabel('leg_r_lo')).toBe('오른 정강이')
    expect(partLabel('fl_l_foot')).toBe('왼 앞발')
    expect(partLabel('pelvis')).toBe('골반')
    expect(partLabel('arm_far_lo')).toBe('먼 아래팔')
    const fit = biped()
    const doc = pixelDocument(64, 64, ['#c0602e'], { hash: 'a'.repeat(64), ext: 'png' })
    const skeleton = skeletonFromModel(fit, 'biped', modelPicture(fit))
    const withRig = parsePixelDocument({ ...doc, layers: [...doc.layers, { id: 'rig', name: '관절', kind: 'rig-part', visible: true, parts: [], shapes: [], frames: {}, skeleton }] })
    expect(withRig.schemaVersion).toBe(4)
    expect(rigLayer(withRig)?.skeleton?.bones[4].side).toBe('far')
  })

  it('06 폴더의 모형 마스크와 부위 실루엣', () => {
    const fit = biped()
    const json = modelFolderJson(fit, 64, 64)
    expect(json.mask).toHaveLength(64)
    expect(json.mask[0]).toHaveLength(64)
    const torso = json.parts.indexOf('torso')
    const shown = json.mask.flat().filter((i) => i === torso).length
    // The torso drawn alone is bigger than what shows of it: the near arm hides some.
    expect(json.silhouettes.torso.length).toBeGreaterThan(shown)
  })

  it('05에서 모형과 04가 겹치는 정도와 어긋나는 부위를 알린다', () => {
    const fit = biped()
    const picture = modelPicture(fit)
    expect(modelOverlapCheck(fit, picture, 'f')).toMatchObject({ ok: true, amount: '그림 덮음 100% · 그림 위 100%', cellCount: 0 })
    const more = modelPicture(fit)
    for (let y = 0; y < 10; y++) for (let x = 0; x < 10; x++) setPixel(more, x, y, '#123456')
    const wide = modelOverlapCheck(fit, more, 'f')
    expect(wide.cellCount).toBe(100)
    expect(wide.text).toContain('덮지 않은 픽셀 100개')
    const off = modelOverlapCheck(fit, box(), 'f')
    expect(off.ok).toBe(false)
    expect(off.text).toContain('그림과 어긋난 부위')
    expect(off.text).toContain('모형을 다시 맞춘 뒤 모형에서 관절 채우기')
  })

  it('05는 고른 04 판에 맞춘 확정 모형을 고르고, 맞는 모형이 없으면 실행 전에 거절한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '모형 판', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
    const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    const blob = await asset.blobs.put(encodePng(box()), 'png')
    await touch.createDraft(pixelDocument(64, 64, ['#c0602e'], blob), 'human', { inputs: [], startedFrom: null })
    const touch1 = await touch.commitVersion('human')
    await openStage(target(MANNEQUIN_STAGE))
    await confirmStage(target(MANNEQUIN_STAGE), hash(await openStage(target(MANNEQUIN_STAGE))))
    const touch2 = await touch.commitVersion('human', [{ assetId: asset.meta.assetId, stageId: '03-clean', version: 9, hash: 'x' }])
    // 모형 v2 fitted to 04 v2.
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    await model.commitVersion('human', [{ assetId: asset.meta.assetId, stageId: TOUCH, version: touch2.version, hash: touch2.documentHash }])
    const pairs = async (inputVersion?: number) => (await prepareStageRun({ target: target('05-joints'), worker: script, task: { kind: 'stage' }, seenDraftHash: null }, { inputVersion }))
      .inputs.map(({ stageId, version }) => [stageId, version])
    expect(touch1.version).toBe(1)
    expect(await pairs(1)).toEqual([[TOUCH, 1], [MANNEQUIN_STAGE, 1]])
    expect(await pairs(2)).toEqual([[TOUCH, 2], [MANNEQUIN_STAGE, 2]])
    expect(await pairs()).toEqual([[TOUCH, 2], [MANNEQUIN_STAGE, 2]])
    await touch.commitVersion('human', [{ assetId: asset.meta.assetId, stageId: '03-clean', version: 10, hash: 'y' }])
    await expect(pairs(3)).rejects.toThrow('손질 3판에 맞춘 확정 모형이 없습니다')
  })

  it.skipIf(!pythonPath)('새 두발을 propose 없이 모형에서 05와 06까지 채우고 확정한다', async () => {
    const lib = await tempLibrary()
    const { asset } = await createCharacter(lib.root, { name: '모형 두발', request: '오른쪽을 보는 사람', gameId: null, partRig: 'biped', mannequin: true })
    const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
    const fit = biped()
    const picture = modelPicture(fit)
    const colors = new Set<string>()
    for (let i = 0; i < picture.data.length; i += 4) if (picture.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => picture.data[i + c].toString(16).padStart(2, '0')).join('')}`)
    const touch = new StageStore<PixelDocument>(asset, TOUCH)
    await touch.createDraft(pixelDocument(64, 64, [...colors], await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    expect((await listStages(target(TOUCH))).graph.stages.find(({ id }) => id === '05-joints')?.inputs).toEqual([TOUCH, MANNEQUIN_STAGE])

    // 모형: the draft fits the picture's box; put the picture's pose in and confirm.
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    await openStage(target(MANNEQUIN_STAGE))
    const draft = await model.readDraft()
    const found = mannequinLayer(draft.document)!
    await model.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
    const modelView = await openStage(target(MANNEQUIN_STAGE))
    expect(modelView.checks?.checks.filter(({ ok, level }) => !ok && level === 'block')).toEqual([])
    await confirmStage(target(MANNEQUIN_STAGE), hash(modelView))

    const run = async (stageId: string, task: RunStartRequest['task'] = { kind: 'stage' }, seen: string | null = null) => {
      const prepared = await prepareStageRun({ target: target(stageId), worker: script, task, seenDraftHash: seen }, { pythonPath })
      const dir = await tempDir()
      await acceptPixelStage(prepared, await runPixelStage(prepared, dir), `r-${stageId}-${task.kind}`)
      return { prepared, dir }
    }
    const joints = await run('05-joints')
    expect(joints.prepared.inputs.map(({ stageId }) => stageId)).toEqual([TOUCH, MANNEQUIN_STAGE])
    // No propose: the fit Python got is the projection itself.
    expect(JSON.parse(await readFile(join(joints.dir, 'in.json'), 'utf8')).mode).toBe('joints')
    const view05 = await openStage(target('05-joints'))
    const sk = rigLayer((await new StageStore<PixelDocument>(asset, '05-joints').readDraft()).document)!.skeleton!
    expect(sk).toEqual(skeletonFromModel(fit, 'biped', picture))
    expect(view05.checks?.checks.find(({ id }) => id === 'modelJoints')).toMatchObject({ ok: true, label: '모형과 다른 관절' })
    expect(view05.checks?.checks.filter(({ ok, level }) => !ok && level === 'block')).toEqual([])
    await confirmStage(target('05-joints'), hash(view05))

    const parts = await run('06-parts')
    expect(JSON.parse(await readFile(join(parts.dir, 'model.json'), 'utf8')).parts).toContain('torso')
    const view06 = await openStage(target('06-parts'))
    expect(view06.checks?.checks.find(({ id }) => id === 'recompose')).toMatchObject({ ok: true, amount: '0픽셀' })
    const doc06 = (await new StageStore<PixelDocument>(asset, '06-parts').readDraft()).document
    const rig = rigLayer(doc06)!
    expect(rig.parts.map((p) => p.name)).toContain('오른 위팔')
    // The mask made the cut: every part got the cells of its own colour.
    expect(rig.parts.map((p) => p.id).sort()).toEqual(sk.slots!.map((s) => s.id).sort())

    const check = await run('06-parts', { kind: 'check', question: '부위 검사' }, hash(view06))
    const flex = JSON.parse(await readFile(join(check.dir, 'out', 'checks.json'), 'utf8')).find((c: { id: string }) => c.id === 'flex')
    expect(Object.keys(flex.limbs ?? {}).length).toBeGreaterThan(0)
    expect(flex.image).toBe('review/flex-4x.png')
    await readFile(join(check.dir, 'out', 'look', 'flex-4x.png'))
    // AIXEL_M10C_OUT: keep the 05 joints picture and the 06 flex sheet to look at.
    const out = process.env.AIXEL_M10C_OUT
    if (out) {
      await copyFile(join(joints.dir, 'out', 'review', 'joints-8x.png'), join(out, 'model-05-joints-8x.png')).catch(() => undefined)
      await copyFile(join(check.dir, 'out', 'look', 'flex-4x.png'), join(out, 'model-06-flex-4x.png'))
    }
    await confirmStage(target('06-parts'), hash(await openStage(target('06-parts'))))
  }, 120_000)
})

it('검 끝이 발 아래까지 내려가도 06 뼈대의 바닥 줄은 맞춘 발에 둔다', () => {
  const fit = biped()
  const picture = box()
  for (let y = 40; y < 64; y++) setPixel(picture, 38, y, '#c0602e')
  fit.ground.y = 60
  expect(skeletonFromModel(fit, 'biped', picture).groundY).toBe(59)
})

it('쿼터뷰에서는 모형 중심보다 아래에 보이는 가까운 발이 바닥 줄이다', () => {
  const fit = { ...initialFit('humanoid', { azimuth: 315, elevation: 30 }, box()), rest: {} }
  const picture = modelPicture(fit)
  const bottom = opaqueBox(picture)!.bottom
  expect(bottom).toBeGreaterThan(Math.ceil(fit.ground.y) - 1)
  expect(skeletonFromModel(fit, 'biped', picture).groundY).toBe(bottom)
  for (let y = 40; y < 64; y++) setPixel(picture, 38, y, '#c0602e')
  expect(skeletonFromModel(fit, 'biped', picture).groundY).toBe(bottom)
})

it('발보다 낮은 꼬리와 그림에 없는 발 투영은 바닥 줄에서 뺀다', () => {
  const fit = { ...initialFit('humanoid', { azimuth: 315, elevation: 30 }, box()), rest: {} }
  const picture = modelPicture(fit)
  const mask = mannequinModel.partMask(fit, mannequinModel.posedModel(fit), 64, 64)
  mask.cells[62 * 64 + 10] = mask.parts.push('tail')
  setPixel(picture, 10, 62, '#c0602e')
  setPixel(picture, 0, 63, '#c0602e')
  const projection = vi.spyOn(mannequinModel, 'partMask').mockReturnValue(mask)
  try {
    expect(skeletonFromModel(fit, 'biped', picture).groundY).toBe(59)
    picture.data.fill(0, 59 * 64 * 4, 60 * 64 * 4)
    expect(skeletonFromModel(fit, 'biped', picture).groundY).toBe(58)
  } finally {
    projection.mockRestore()
  }
})
