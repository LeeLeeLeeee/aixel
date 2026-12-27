import { describe, expect, it } from 'vitest'
import { Matrix4 } from 'three'
import { parsePixelDocument, type PixelDocument } from '../../src/core/methods/pixel/document'
import { drawPoseFit, guidePng, initialFit, mannequinChanges, mannequinChecks, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { fitBodyToPicture } from '../../src/shared/placeOnPicture'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { addMannequin, confirmStage, createCharacter, listStages, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { bodyPlanFor } from '../../src/shared/bodyPlan'
import { MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { clampShift, fitEdits, fitToPicture, ringValue } from '../../src/shared/mannequinHandles'
import { angleFrame, angleMatrix, parentFrame, posedModel } from '../../src/shared/mannequinModel'
import { PIXEL_CHARACTER_BASE, type StageTarget } from '../../src/shared/stages'
import type { RigBody } from '../../src/shared/stageSetup'
import { DARK, RED, tempLibrary } from './helpers'
import { join } from 'node:path'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths } from '../../src/core/library'
import { openAsset } from '../../src/core/asset'

const TOUCH = PIXEL_CHARACTER_BASE[3]

/** A standing figure 64 wide, 64 high: rows 8..59 painted. */
function figure(): Buffer {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, x === 26 ? DARK : RED)
  return encodePng(image)
}

async function character(partRig: RigBody | undefined, mannequin: boolean) {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '모형 시험', request: '서 있는 사람', gameId: null, partRig, mannequin })
  const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
  return { lib, asset, target }
}

/** A confirmed 04 holding the figure (the steps before it are not needed here). */
async function confirmedTouch(asset: Awaited<ReturnType<typeof character>>['asset']): Promise<void> {
  const image = await asset.blobs.put(figure(), 'png')
  const store = new StageStore<PixelDocument>(asset, TOUCH)
  await store.createDraft(pixelDocument(64, 64, [RED, DARK], image), 'human', { inputs: [], startedFrom: null })
  await store.commitVersion('human')
}

describe('모형 단계 (M10a)', () => {
  it('두발과 네발 리그를 고른 캐릭터만 04 다음에 모형 단계를 넣는다', async () => {
    const ids = async (partRig: RigBody | undefined, mannequin: boolean) => {
      const { target } = await character(partRig, mannequin)
      return (await listStages(target(TOUCH))).graph.stages.map(({ id }) => id)
    }
    expect(await ids('biped', true)).toEqual(['01-design', '02-pixel', '03-clean', '04-touch', '05-layers', 'mannequin', '05-joints', '06-parts'])
    expect(await ids('quadruped', true)).toContain('mannequin')
    expect(await ids('custom', true)).not.toContain('mannequin')
    expect(await ids(undefined, true)).not.toContain('mannequin')
    expect(await ids('biped', false)).not.toContain('mannequin')
  })

  it('「모형 단계 더하기」는 한 번만 되고 그 뒤 그래프에 단계가 생긴다', async () => {
    const { target } = await character('quadruped', false)
    expect((await listStages(target(TOUCH))).graph.mannequinAddable).toBe(true)
    await addMannequin(target(TOUCH))
    const { graph } = await listStages(target(TOUCH))
    expect(graph.stages.map(({ id }) => id)).toContain(MANNEQUIN_STAGE)
    expect(graph.mannequinAddable).toBe(false)
    await expect(addMannequin(target(TOUCH))).rejects.toThrow('이미 모형 단계가 있습니다')
  })

  it('04 확정본에서 모형 작업본을 만들고, 고친 값을 확정하면 다시 열어도 같은 값이다', async () => {
    const { asset, target } = await character('biped', true)
    await confirmedTouch(asset)
    const opened = await openStage(target(MANNEQUIN_STAGE))
    const store = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    const { document } = await store.readDraft()
    expect(document.schemaVersion).toBe(4)
    const fit = mannequinLayer(document)!.layer.mannequin
    expect(fit.template).toBe('humanoid')
    // Fitted over the picture's box: the model stays on the canvas, so nothing blocks confirming.
    expect(opened.checks!.checks.find(({ id }) => id === 'mannequin-canvas')).toMatchObject({ ok: true, level: 'block' })
    expect(opened.checks!.checks.find(({ id }) => id === 'mannequin-bottom')?.text).toContain('발 줄')

    // Out of range: refused whole, nothing written.
    expect(() => mannequinChanges(document, [{ path: ['rest', 'leg_l_lo.bend'], before: null, after: 200 }])).toThrow('0–150°')
    expect(() => mannequinChanges(document, [{ path: ['rest', 'leg_l_lo.bend'], before: 10, after: 20 }])).toThrow('그사이 바뀌어')
    expect(() => mannequinChanges(document, [{ path: ['joints', 'head'], before: null, after: { x: 0, y: 0.5, z: 0 } }])).toThrow('±0.15')

    const edits = [
      { path: ['rest', 'torso.bend'] as ['rest', string], before: null, after: 40 },
      { path: ['joints', 'arm_l_up'] as ['joints', string], before: null, after: { x: 0.02, y: -0.01, z: 0 } },
      { path: ['body', 'head'] as ['body', string], before: null, after: 0.22 }
    ]
    await store.applyEdit({ author: 'human', reason: '시험', baseHash: documentHash(document), changes: mannequinChanges(document, edits) })
    const edited = (await store.readDraft()).document
    const after = mannequinLayer(edited)!.layer.mannequin
    expect(after.rest['torso.bend']).toBe(40)
    expect(after.joints.arm_l_up).toEqual({ x: 0.02, y: -0.01, z: 0 })

    const raised = { ...after, rest: { ...after.rest, 'root.y': 0.15 } }
    await store.applyEdit({ author: 'human', reason: '자세 옮기기', baseHash: documentHash(edited), changes: mannequinChanges(edited, fitEdits(after, raised)) })
    const raisedDoc = (await store.readDraft()).document
    const resizedHead = { ...raised, body: { ...raised.body, head: 0.2 } }
    const bodyEdits = fitEdits(raised, resizedHead)
    expect(bodyEdits.map(({ path }) => path)).toEqual([['body', 'head']])
    await store.applyEdit({ author: 'human', reason: '머리 높이 0.2', baseHash: documentHash(raisedDoc), changes: mannequinChanges(raisedDoc, bodyEdits) })
    const resizedDoc = (await store.readDraft()).document
    expect(mannequinLayer(resizedDoc)!.layer.mannequin).toEqual(resizedHead)
    expect((await openStage(target(MANNEQUIN_STAGE))).model?.lastEdit).toBe('머리 높이 기본의 122% → 기본의 111%')
    const [bodyEdit, rootEdit] = (await store.readDraft()).history.done.slice(-2).reverse()
    await store.undoEdit({ id: bodyEdit, baseHash: documentHash(resizedDoc), author: 'human' })
    await store.undoEdit({ id: rootEdit, baseHash: documentHash(raisedDoc), author: 'human' })

    // 되돌리기 brings the saved values back, 다시 하기 the edit.
    const [id] = (await store.readDraft()).history.done.slice(-1)
    await store.undoEdit({ id, baseHash: documentHash(edited), author: 'human' })
    expect(mannequinLayer((await store.readDraft()).document)!.layer.mannequin).toEqual(fit)
    await store.redo({ id, baseHash: documentHash((await store.readDraft()).document) })

    const view = await openStage(target(MANNEQUIN_STAGE))
    await confirmStage(target(MANNEQUIN_STAGE), view.draft!.documentHash)
    const version = await store.latestVersion()
    const reread = parsePixelDocument(JSON.parse(JSON.stringify(version!.document)))
    expect(mannequinLayer(reread)!.layer.mannequin).toEqual(after)
    expect(documentHash(reread)).toBe(version!.documentHash)
  })

  // M29 (M25 A08): a top-down biped's model started facing right (e), so 07 took e as the base and refused e, which the
  // screen still offered; the person turned the model to the front and confirmed 모형, 05 and 06 again.
  it('탑다운 두발 캐릭터의 모형은 정면(s)을 보고, 네발은 오른옆(e)을 본다 (M29)', async () => {
    const facing = async (partRig: RigBody) => {
      const lib = await tempLibrary()
      await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'top-game.json'), {
        schemaVersion: 1, gameId: 'top-game', version: 1, view: 'top', camera: 'top-down', tileSize: null, palette: null,
        style: null, referenceHeight: null, characters: [], items: []
      })
      const { asset } = await createCharacter(lib.root, { name: '탑다운', request: '서 있는 사람', gameId: 'top-game', partRig, mannequin: false })
      const target = (stageId: string): StageTarget => ({ root: lib.root, assetId: asset.meta.assetId, stageId })
      await addMannequin(target(TOUCH))
      await confirmedTouch(await openAsset(lib, asset.meta.assetId))
      await openStage(target(MANNEQUIN_STAGE))
      const { document } = await new StageStore<PixelDocument>(await openAsset(lib, asset.meta.assetId), MANNEQUIN_STAGE).readDraft()
      return mannequinLayer(document)!.layer.mannequin.view
    }
    expect(await facing('biped')).toEqual({ azimuth: 0, elevation: 50 })
    expect(await facing('quadruped')).toEqual({ azimuth: 270, elevation: 50 })
  })

  it('모형이 없는 문서는 판 3과 해시를 그대로 둔다', async () => {
    const plain = pixelDocument(8, 8, [RED])
    const parsed = parsePixelDocument(JSON.parse(JSON.stringify(plain)))
    expect(parsed.schemaVersion).toBe(3)
    expect(documentHash(parsed)).toBe(documentHash(plain))
  })

  it('같은 입력의 자세 PNG는 두 번 그려도 같고, 4배는 1배를 칸마다 넓힌 것이다', () => {
    const fit: MannequinFit = {
      template: 'quadruped', templateVersion: 1, body: {}, joints: {}, extras: [], rest: { 'tail_1.lift': 20 },
      view: { azimuth: 270, elevation: 0 }, scale: 40, ground: { x: 32, y: 60 }
    }
    const one = guidePng(fit, fit.rest, 64, 64, { joints: true })
    expect(guidePng(fit, fit.rest, 64, 64, { joints: true }).equals(one)).toBe(true)
    const small = decodePng(one)
    const big = decodePng(guidePng(fit, fit.rest, 64, 64, { joints: true, zoom: 4 }))
    expect(big.width).toBe(256)
    for (const [x, y] of [[10, 40], [32, 50], [50, 30]]) {
      expect([...big.data.subarray(((y * 4 + 2) * 256 + x * 4 + 1) * 4, ((y * 4 + 2) * 256 + x * 4 + 1) * 4 + 4)])
        .toEqual([...small.data.subarray((y * 64 + x) * 4, (y * 64 + x) * 4 + 4)])
    }
  })
})

const SIDE: MannequinFit = {
  template: 'humanoid', templateVersion: 1, body: {}, joints: {}, extras: [], rest: {},
  view: { azimuth: 270, elevation: 0 }, scale: 40, ground: { x: 32, y: 60 }
}

describe('모형 손잡이', () => {
  /**
   * What the rotate ring does to the part: the stand-in sits on the angle's frame and turns `deg` about the angle's
   * axis there. The part's frame in its parent's frame after that turn, worked out from the old pose.
   */
  function turnedLocal(fit: MannequinFit, id: string, name: string, deg: number): Matrix4 {
    const model = posedModel(fit)
    const def = model.template.parts.find((p) => p.id === id)!
    const axis = def.angles.find((a) => a.name === name)!.axis
    const frame = angleFrame(fit, model, fit.rest, id, name)
    const rad = (deg * Math.PI) / 180
    const turn = axis === 'x' ? new Matrix4().makeRotationX(rad) : axis === 'y' ? new Matrix4().makeRotationY(rad) : new Matrix4().makeRotationZ(rad)
    const world = frame.clone().multiply(turn).multiply(frame.clone().invert()).multiply(model.world.get(id)!)
    return parentFrame(fit, model, fit.rest, id).invert().multiply(world)
  }
  const localOf = (fit: MannequinFit, id: string): Matrix4 => {
    const model = posedModel(fit)
    return parentFrame(fit, model, fit.rest, id).invert().multiply(model.world.get(id)!)
  }
  const near = (a: Matrix4, b: Matrix4): void => a.elements.forEach((v, i) => expect(v).toBeCloseTo(b.elements[i], 6))

  it('링은 고른 각도 하나만 바꾸고, 부위는 손잡이가 돈 만큼 돈다 (90°를 넘을 때, 100°에서 시작할 때, 왼쪽과 오른쪽)', () => {
    for (const id of ['arm_l_up', 'arm_r_up']) {
      for (const [from, deg] of [[80, 20], [100, 15], [100, -15], [120, 30]]) {
        const fit = { ...SIDE, rest: { [`${id}.spread`]: from, [`${id}.raise`]: 30, [`${id}.twist`]: -20 } }
        const angle = bodyPlanFor({ template: 'humanoid', templateVersion: 1 }).parts.find((p) => p.id === id)!.angles.find((a) => a.name === 'spread')!
        const mirror = id === 'arm_r_up' ? -1 : 1
        const turned = angle.sign * mirror * deg
        const { rest, stopped } = ringValue(fit, id, 'spread', from, turned, false)
        expect(stopped).toBeNull()
        expect(rest).toEqual({ ...fit.rest, [`${id}.spread`]: from + deg })
        // The pose the new value makes is the one the turned handle shows.
        near(localOf({ ...fit, rest }, id), turnedLocal(fit, id, 'spread', turned))
      }
    }
    // The other angles of a limb turn about their own frames too.
    for (const [id, name] of [['arm_l_up', 'raise'], ['arm_r_up', 'twist'], ['torso', 'side'], ['leg_r_up', 'twist']]) {
      const fit = { ...SIDE, rest: { [`${id}.raise`]: 40, [`${id}.spread`]: 60, [`${id}.bend`]: 20 } }
      const angle = bodyPlanFor({ template: 'humanoid', templateVersion: 1 }).parts.find((p) => p.id === id)!.angles.find((a) => a.name === name)!
      const mirror = id.includes('_r_') && angle.axis !== 'x' ? -1 : 1
      const { rest } = ringValue(fit, id, name, fit.rest[`${id}.${name}`] ?? 0, angle.sign * mirror * 10, false)
      near(localOf({ ...fit, rest }, id), turnedLocal(fit, id, name, angle.sign * mirror * 10))
    }
  })

  it('Shift면 5°씩, 범위를 넘으면 끝에서 멈추고 까닭을 말한다', () => {
    expect(ringValue(SIDE, 'arm_l_up', 'spread', 100, 12.3, true).rest['arm_l_up.spread']).toBe(110)
    expect(ringValue(SIDE, 'arm_l_up', 'spread', 100, 12.3, false).rest['arm_l_up.spread']).toBe(112)
    const { rest, stopped } = ringValue(SIDE, 'leg_l_lo', 'bend', 140, 30, false)
    expect(rest['leg_l_lo.bend']).toBe(150)
    expect(stopped).toContain('0–150°')
    expect(ringValue(SIDE, null, 'yaw', 170, 30, true).rest['root.yaw']).toBe(180)
    expect(clampShift({ x: 0.3, y: 0, z: -0.01 })).toEqual({ shift: { x: 0.15, y: 0, z: -0.01 }, stopped: true })
    const edits = fitEdits(SIDE, { ...SIDE, rest, scale: 41 })
    expect(edits.map(({ path }) => path.join('.'))).toEqual(['rest.leg_l_lo.bend', 'scale'])
    expect(new Matrix4().identity().equals(angleMatrix([], null, () => 0))).toBe(true)
  })
})

describe('모형 검사', () => {
  const picture = { width: 64, height: 64, data: new Uint8Array(64 * 64 * 4) }
  const canvas = (fit: MannequinFit) => mannequinChecks(fit, picture).find(({ id }) => id === 'canvas')!

  it('캔버스 안, 일부 밖, 전부 밖을 모형이 그려지는 자리로 가린다', () => {
    expect(canvas(SIDE)).toMatchObject({ ok: true, level: 'block', text: '모형이 캔버스 안에 있습니다' })
    const partly = canvas({ ...SIDE, ground: { x: 0, y: 60 } })
    expect(partly.ok).toBe(false)
    expect(partly.text).toMatch(/^모형이 캔버스 밖으로 \d+칸 나갑니다/)
    // The review's case: moved 2 heights forward, the whole figure is off the 64×64 canvas.
    const gone = canvas({ ...SIDE, rest: { 'root.z': 2 } })
    expect(gone.ok).toBe(false)
    expect(gone.text).toContain('모형 전체가 캔버스 밖에 있습니다')
    expect(canvas({ ...SIDE, rest: { 'root.y': 2 } }).text).toContain('모형 전체가 캔버스 밖에 있습니다')
  })

  // M29: M25 B03 물고기 755칸, B05 네발 14칸, M27 A 꼬리 사람 151칸. The first fit and 「손질 그림에 맞추기」 matched the
  // painted box's height (a long body then runs past both sides) and moved across to the feet (a tail drawn to one side
  // pushed the model past that edge).
  it('처음 맞춘 모형과 손질 그림에 맞추기는 캔버스 안에 들어온다 (M29)', () => {
    const paint = (width: number, height: number, cells: (x: number, y: number) => boolean) => {
      const image = blankImage(width, height)
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (cells(x, y)) setPixel(image, x, y, RED)
      return image
    }
    const inside = (fit: MannequinFit, image: ReturnType<typeof blankImage>) => mannequinChecks(fit, image).find(({ id }) => id === 'canvas')!
    // A fish seen from the side, 60 cells long and 44 high on an 80×64 canvas.
    const fish = paint(80, 64, (x, y) => x >= 10 && x <= 69 && y >= 15 && y <= 58)
    const fishFit = initialFit('fish', { azimuth: 270, elevation: 0 }, fish)
    expect(inside(fishFit, fish)).toMatchObject({ ok: true, text: '모형이 캔버스 안에 있습니다' })
    // A beast seen from above at 45°, its lower half drawn mostly near the right edge (old: 95 cells past it).
    const beast = paint(64, 64, (x, y) => (y >= 20 && y <= 40 && x >= 4 && x <= 50) || (y > 40 && y <= 59 && x >= 40 && x <= 62))
    const beastFit = initialFit('quadruped', { azimuth: 315, elevation: 30 }, beast)
    expect(inside(beastFit, beast)).toMatchObject({ ok: true })
    // 「손질 그림에 맞추기」 from a model moved away gives the same place.
    expect({ ...fishFit, ...fitToPicture({ ...fishFit, scale: 20, ground: { x: 0, y: 10 } }, fish) }).toEqual(fishFit)
  })
})

describe('짧은 다리의 옆모습', () => {
  const view = { azimuth: 270, elevation: 0 }
  function roundBody() {
    const picture = blankImage(64, 64)
    for (let y = 8; y <= 55; y++) for (let x = 10; x <= 52; x++) {
      const half = y < 34 ? 20 : y < 36 ? 13 : 16
      const feet = Math.abs(x - 24) <= 4 || Math.abs(x - 39) <= 4
      if (y < 53 ? Math.abs(x - 31) <= half : feet) setPixel(picture, x, y, RED)
    }
    setPixel(picture, 31, 53, RED)
    return picture
  }

  it('머리와 다리 비율이 달라도 그림 안에 들어간 사람 모형을 통과시키지 않는다', () => {
    const picture = roundBody()
    const fit = drawPoseFit('humanoid', view, picture)
    const human = { ...fit, body: {} }
    expect(mannequinChecks(human, picture)).toContainEqual(expect.objectContaining({ id: 'proportions', ok: false }))
    expect(fit.body.head).toBeCloseTo(26 / 48, 1)
    expect(fit.body.leg).toBeLessThan(0.2)
    expect(mannequinChecks(fit, picture).filter((check) => !check.ok)).toEqual([])
  })

  it('긴 외투를 입은 사람은 넓은 모자나 옆으로 든 무기가 있어도 머리가 큰 몸으로 보지 않는다', () => {
    for (const [left, top, right, bottom] of [[26, 12, 70, 15], [55, 36, 92, 38]]) {
      const picture = blankImage(96, 96)
      for (let y = 0; y < 96; y++) for (let x = 0; x < 96; x++) {
        const body = y < 14 ? false : y < 28 ? x >= 41 && x <= 55 : y < 73 ? x >= 42 && x <= 54
          : y < 78 && ((x >= 40 && x <= 45) || (x >= 51 && x <= 56))
        if (body || (x >= left && x <= right && y >= top && y <= bottom)) setPixel(picture, x, y, RED)
      }
      expect(drawPoseFit('humanoid', view, picture).body).toEqual({})
    }
  })

  it('비율이 맞으면 사람이 정한 몸 값을 두고 크기와 자리만 맞춘다', () => {
    const picture = roundBody()
    const fit = drawPoseFit('humanoid', view, picture)
    const mine = { ...fit, scale: 30, body: { ...fit.body, head: 0.5, arm: 0.3, depth: 0.2 } }
    const next = fitBodyToPicture(mine, picture)
    expect(next.body).toEqual(mine.body)
    expect(next.rest).toEqual(mine.rest)
    expect(next.scale).not.toBe(30)
  })

  it('두 발이 보이지 않거나 다른 방향과 몸이면 사람형 비율을 추측하지 않는다', () => {
    const picture = roundBody()
    expect(drawPoseFit('quadruped', view, picture).body).toEqual({})
    expect(drawPoseFit('humanoid', { ...view, elevation: 30 }, picture).body).toEqual({})
    for (let y = 53; y <= 55; y++) for (let x = 23; x <= 40; x++) setPixel(picture, x, y, RED)
    expect(drawPoseFit('humanoid', view, picture).body).toEqual({})
  })
})
