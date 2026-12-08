import { describe, expect, it } from 'vitest'
import { Matrix4 } from 'three'
import { parsePixelDocument, type PixelDocument } from '../../src/core/methods/pixel/document'
import { guidePng, mannequinChanges, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { blankImage, decodePng, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { addMannequin, confirmStage, createCharacter, listStages, openStage } from '../../src/core/stages'
import { pixelDocument } from '../../src/core/stages/pictures'
import { MANNEQUIN_STAGE, MANNEQUIN_TEMPLATES, type MannequinFit } from '../../src/shared/mannequin'
import { clampShift, clampTurn, fitEdits, followTurn, turnValues } from '../../src/shared/mannequinHandles'
import { angleMatrix } from '../../src/shared/mannequinModel'
import { PIXEL_CHARACTER_BASE, type StageTarget } from '../../src/shared/stages'
import type { RigBody } from '../../src/shared/stageSetup'
import { DARK, RED, tempLibrary } from './helpers'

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
    expect(await ids('biped', true)).toEqual(['01-design', '02-pixel', '03-clean', '04-touch', 'mannequin', '05-joints', '06-parts'])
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
      { path: ['rest', 'leg_l_lo.bend'] as ['rest', string], before: null, after: 40 },
      { path: ['joints', 'arm_l_up'] as ['joints', string], before: null, after: { x: 0.02, y: -0.01, z: 0 } },
      { path: ['body', 'head'] as ['body', string], before: null, after: 0.22 }
    ]
    await store.applyEdit({ author: 'human', reason: '시험', baseHash: documentHash(document), changes: mannequinChanges(document, edits) })
    const edited = (await store.readDraft()).document
    const after = mannequinLayer(edited)!.layer.mannequin
    expect(after.rest['leg_l_lo.bend']).toBe(40)
    expect(after.joints.arm_l_up).toEqual({ x: 0.02, y: -0.01, z: 0 })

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

describe('모형 손잡이', () => {
  it('부위를 돌린 회전에서 각도 값을 그대로 읽어 낸다 (왼쪽, 오른쪽)', () => {
    const template = MANNEQUIN_TEMPLATES.humanoid
    for (const id of ['arm_l_up', 'arm_r_up', 'torso', 'leg_r_lo']) {
      const def = template.parts.find((p) => p.id === id)!
      const values = Object.fromEntries(def.angles.map((a, i) => [a.name, Math.round((a.min + a.max) / 2 + (i + 1) * 7) % Math.max(1, a.max) || 5]))
      const rotation = angleMatrix(def.angles, def.side, (name) => values[name])
      const read = turnValues(def.angles, def.side, rotation)
      for (const a of def.angles) expect(read[a.name]).toBeCloseTo(values[a.name], 6)
    }
  })

  it('범위를 넘은 손잡이 값은 끝에서 멈추고 까닭을 말한다', () => {
    const fit: MannequinFit = {
      template: 'humanoid', templateVersion: 1, body: {}, joints: {}, extras: [], rest: {},
      view: { azimuth: 270, elevation: 0 }, scale: 40, ground: { x: 32, y: 60 }
    }
    const { rest, stopped } = clampTurn(fit, 'leg_l_lo', { bend: 170 })
    expect(rest['leg_l_lo.bend']).toBe(150)
    expect(stopped).toContain('0–150°')
    expect(clampShift({ x: 0.3, y: 0, z: -0.01 })).toEqual({ shift: { x: 0.15, y: 0, z: -0.01 }, stopped: true })
    const edits = fitEdits(fit, { ...fit, rest, scale: 41 })
    expect(edits.map(({ path }) => path.join('.'))).toEqual(['rest.leg_l_lo.bend', 'scale'])
    expect(new Matrix4().identity().equals(angleMatrix([], null, () => 0))).toBe(true)
    // Pulled on past 150°, the rotation reads −150° (210° round); followed from 170° it stays past the end.
    expect(followTurn({ bend: -150 }, { bend: 170 })).toEqual({ bend: 210 })
    expect(clampTurn(fit, 'leg_l_lo', followTurn({ bend: -150 }, { bend: 170 })).rest['leg_l_lo.bend']).toBe(150)
  })
})
