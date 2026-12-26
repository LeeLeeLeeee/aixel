import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  actLibraryDoc, ensureMannequinDefaults, listMannequinLibrary, openLibraryDoc, readLibraryVersion, removeLibraryDoc, startMotion, startPoseSet
} from '../../src/core/mannequinLibrary'
import { assetPaths, configurationRoot, createAsset, saveAssetMeta } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { motionSheet, sheetClashes, writeMotionSheet } from '../../src/core/mannequinSheet'
import { decodePng } from '../../src/core/png'
import { motionGround, motionPose } from '../../src/shared/bodyMotion'
import { DIRECTION_AZIMUTH, type MannequinPose, type MannequinTemplateId } from '../../src/shared/mannequin'
import {
  copyToOtherSide, cutInAir, cutPose, defaultMotions, defaultPoseSet, flipPose, libraryDocProblem, plantedParts, previewFit,
  type MotionDoc
} from '../../src/shared/mannequinMotion'
import { guideRgba, partMask, posedModel, projectJoints, screenBounds } from '../../src/shared/mannequinModel'
import { cutRgba, motionForSheet, sheetFrame } from '../../src/shared/mannequinSheet'
import { tempLibrary } from './helpers'

const VIEWS = { side: { direction: 'e', elevation: 0 }, top: { direction: 's', elevation: 50 }, quarter: { direction: 'se', elevation: 30 } } as const
const fitFor = (template: MannequinTemplateId, view: { direction: string; elevation: number }, body: Record<string, number> = {}) =>
  previewFit({ template, templateVersion: 1 }, { azimuth: DIRECTION_AZIMUTH[view.direction], elevation: view.elevation }, body)
const walk = (template: MannequinTemplateId): MotionDoc => defaultMotions(template).find((m) => m.id.endsWith('walk'))!.doc

describe('자세 뒤집기 (M10b)', () => {
  const human: MannequinPose = { 'arm_l_up.raise': 40, 'arm_l_up.spread': 30, 'arm_l_up.twist': 20, 'neck.turn': 25, 'neck.tilt': -10, 'neck.nod': 15, 'torso.side': 12, 'root.yaw': 30, 'root.x': 0.2 }
  const quad: MannequinPose = { 'tail_1.swing': 40, 'tail_1.raise': 30, 'tail_2.swing': -20, 'fl_l_up.raise': 30, 'neck.turn': 20 }

  it('한쪽 어깨, 목, 꼬리를 움직인 자세는 두 번 뒤집으면 원래 값이다', () => {
    expect(flipPose({ template: 'humanoid', templateVersion: 1 }, flipPose({ template: 'humanoid', templateVersion: 1 }, human))).toEqual(human)
    expect(flipPose({ template: 'quadruped', templateVersion: 1 }, flipPose({ template: 'quadruped', templateVersion: 1 }, quad))).toEqual(quad)
    expect(flipPose({ template: 'humanoid', templateVersion: 1 }, human)).toMatchObject({ 'arm_r_up.raise': 40, 'arm_r_up.spread': 30, 'arm_r_up.twist': 20, 'neck.turn': -25, 'neck.tilt': 10, 'neck.nod': 15, 'root.x': -0.2 })
  })

  it('한 번 뒤집으면 앞에서 본 가이드가 좌우로 반사된다 (부위도 반대쪽 짝)', () => {
    for (const [template, pose] of [['humanoid', human], ['quadruped', quad]] as const) {
      const W = 96
      const fit = { ...fitFor(template, { direction: 's', elevation: 0 }), ground: { x: W / 2, y: 80 } }
      const a = partMask(fit, posedModel(fit, pose), W, 96)
      const b = partMask(fit, posedModel(fit, flipPose({ template, templateVersion: 1 }, pose)), W, 96)
      const swap = (id: string): string => id.replace(/_(l|r)(?=_|$)/, (m) => (m === '_l' ? '_r' : '_l'))
      let painted = 0, wrong = 0
      for (let y = 0; y < 96; y++) {
        for (let x = 0; x < W; x++) {
          const p = a.cells[y * W + x]
          const q = b.cells[y * W + (W - 1 - x)]
          if (p) painted++
          // Same silhouette mirrored, and each cell belongs to the other side's part.
          if ((p === 0) !== (q === 0) || (p && swap(a.parts[p - 1]) !== b.parts[q - 1])) wrong++
        }
      }
      expect(painted).toBeGreaterThan(300)
      expect(wrong / painted).toBeLessThan(0.02)
    }
  })

  it('반대쪽으로 복사는 고른 짝 부위 값만 반대쪽에 넣는다', () => {
    const pose = { 'arm_l_up.raise': 40, 'arm_l_up.x': 0.02, 'arm_r_up.spread': 10, 'neck.turn': 5 }
    expect(copyToOtherSide({ template: 'humanoid', templateVersion: 1 }, pose, 'arm_l_up')).toEqual({ 'arm_l_up.raise': 40, 'arm_l_up.x': 0.02, 'arm_r_up.raise': 40, 'arm_r_up.x': 0.02, 'neck.turn': 5 })
    expect(copyToOtherSide({ template: 'humanoid', templateVersion: 1 }, pose, 'neck')).toBeNull()
  })
})

describe('동작 컷 (M10b)', () => {
  const motion = (ease: 'step' | 'linear' | 'smooth', loop = false): MotionDoc => ({
    kind: 'motion', name: '시험', template: 'humanoid', templateVersion: 1, loop, travel: 0, hit: null,
    cuts: [{ id: 'a', label: '', ms: 80 }, { id: 'b', label: '', ms: 160 }, { id: 'c', label: '', ms: 100 }, { id: 'd', label: '', ms: 100 }],
    keys: { a: { pose: { 'leg_l_lo.bend': 0 }, ease }, c: { pose: { 'leg_l_lo.bend': 90 }, ease } }
  })

  it('키가 아닌 컷은 경과 시간으로 보간한다 (0, 80, 240ms → 1/3)', () => {
    expect(cutPose(motion('linear'), 1)['leg_l_lo.bend']).toBe(30)
    expect(cutPose(motion('step'), 1)['leg_l_lo.bend'] ?? 0).toBe(0)
    const smooth = cutPose(motion('smooth'), 1)['leg_l_lo.bend']
    expect(smooth).toBeCloseTo(90 * (3 / 9 - 2 / 27) * 1, 2)
    // After the last key: a loop heads back to the first key at the full length (340 → 440ms), otherwise holds.
    expect(cutPose(motion('linear', true), 3)['leg_l_lo.bend']).toBe(45)
    expect(cutPose(motion('linear', false), 3)['leg_l_lo.bend']).toBe(90)
  })

  it('잘못된 동작은 까닭을 말하고 받지 않는다', () => {
    const ok = motion('linear')
    expect(libraryDocProblem(ok)).toBeNull()
    expect(libraryDocProblem({ ...ok, cuts: ok.cuts.map((c, i) => i === 1 ? { ...c, ms: 19 } : c) })).toBe('컷 2: 컷 시간은 20–60000ms 정수입니다')
    expect(libraryDocProblem({ ...ok, keys: { c: ok.keys.c } })).toBe('첫 컷은 키입니다')
    expect(libraryDocProblem({ ...ok, cuts: Array.from({ length: 25 }, (_, i) => ({ id: `c${i}`, label: '', ms: 100 })) })).toBe('컷은 1–24개입니다')
    expect(libraryDocProblem({ ...ok, keys: { ...ok.keys, a: { pose: { 'leg_l_lo.bend': 170 }, ease: 'step' } } })).toBe('컷 1: 왼 정강이 굽히기는 0–150°입니다')
  })

  it('사람형 걷기를 두 체형(머리 0.20, 0.125)에 붙여도 모든 컷에서 디딘 발이 바닥에 닿는다', () => {
    const doc = walk('humanoid')
    for (const head of [0.2, 0.125]) {
      const fit = fitFor('humanoid', VIEWS.side, { head })
      doc.cuts.forEach((cut, i) => {
        const pose = cutPose(doc, i)
        expect(cutInAir(cut, pose)).toBe(false)
        expect(plantedParts(fit, pose).length, `머리 ${head} 컷 ${i + 1}`).toBeGreaterThan(0)
      })
    }
    // The jump pose stands off the floor: no foot is planted.
    const jump = defaultPoseSet('humanoid').poses.find((p) => p.name === '뛰어오르기')!.pose
    expect(plantedParts(fitFor('humanoid', VIEWS.side), jump)).toEqual([])
  })
})

describe('PNG 시트와 라이브러리 문서 (M10b)', () => {
  it('기존 cutRgba 호출은 관절 점에 바닥선을 묶은 출력과 바이트가 같다', () => {
    const doc = walk('humanoid')
    for (const view of Object.values(VIEWS)) {
      const fit = fitFor('humanoid', view)
      const pose = motionPose(fit, doc, 1)
      const frame = sheetFrame(fit, [pose], null)
      for (const ground of ['floor', 'none'] as const) for (const joints of [false, true]) {
        const model = posedModel(frame.fit, pose, ground)
        const bytes = guideRgba(partMask(frame.fit, model, frame.width, frame.height), joints ? projectJoints(frame.fit, model) : null)
        const row = Math.round(frame.fit.ground.y)
        if (ground === 'floor' && joints && view.elevation === 0) {
          for (let x = 0; x < frame.width; x++) {
            const at = (row * frame.width + x) * 4
            if (bytes[at + 3] === 0) bytes.set([110, 110, 110, 255], at)
          }
        }
        expect(cutRgba(frame.fit, pose, frame.width, frame.height, joints, ground)).toEqual(bytes)
      }
    }
  })

  it('옆뷰 시트에서 관절 점 없이 바닥선을 그리고 각 컷을 좌우 반전한다', () => {
    const doc = walk('humanoid')
    const fit = fitFor('humanoid', VIEWS.side)
    const east = motionSheet(doc, fit, 'e', null, { zoom: 1, joints: false, floor: true })
    const west = motionSheet(doc, fit, 'w', null, { zoom: 1, joints: false, floor: true, mirror: true })
    const a = decodePng(east.cuts[0])
    const b = decodePng(west.cuts[0])
    expect(a.data.subarray(east.json.ground.y * a.width * 4, east.json.ground.y * a.width * 4 + 4)).toEqual(Uint8Array.of(110, 110, 110, 255))
    expect(west.json.ground.x).toBe(a.width - east.json.ground.x)
    for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) {
      const left = (y * a.width + x) * 4
      const right = (y * b.width + b.width - 1 - x) * 4
      expect(b.data.subarray(right, right + 4)).toEqual(a.data.subarray(left, left + 4))
    }
  })

  it('ms가 다른 컷을 세 시점으로 찍고, 컷 순서, ms, 캔버스, 기준점이 JSON과 그림에서 같다', async () => {
    const out = process.env.AIXEL_SHEET_OUT
    for (const template of ['humanoid', 'quadruped'] as const) {
      const doc = walk(template)
      for (const [name, view] of Object.entries(VIEWS)) {
        const result = motionSheet(doc, fitFor(template, view), view.direction, null, { zoom: 1, joints: true })
        const sheet = decodePng(result.sheet)
        expect(result.json.cuts.map((c) => [c.id, c.ms])).toEqual(doc.cuts.map((c) => [c.id, c.ms]))
        expect(sheet.width).toBe(result.json.frameWidth * doc.cuts.length)
        expect(sheet.height).toBe(result.json.frameHeight)
        result.cuts.forEach((png, i) => {
          const one = decodePng(png)
          expect([one.width, one.height]).toEqual([result.json.frameWidth, result.json.frameHeight])
          // The cut in the sheet is the cut file, and the floor line sits on the ground row.
          for (let y = 0; y < one.height; y++) {
            expect(Buffer.from(sheet.data.subarray((y * sheet.width + i * one.width) * 4, (y * sheet.width + (i + 1) * one.width) * 4)))
              .toEqual(Buffer.from(one.data.subarray(y * one.width * 4, (y + 1) * one.width * 4)))
          }
          expect(one.data[(result.json.ground.y * one.width + 0) * 4 + 3]).toBe(view.elevation === 0 ? 255 : 0)
          // Nothing is cut off: the outer ring of cells is empty above the floor row.
          for (let x = 0; x < one.width; x++) expect(one.data[x * 4 + 3]).toBe(0)
        })
        const zoom2 = motionSheet(doc, fitFor(template, view), view.direction, null, { zoom: 2, joints: true })
        expect([zoom2.json.frameWidth, zoom2.json.ground.y]).toEqual([result.json.frameWidth * 2, result.json.ground.y * 2])
        if (out) {
          await mkdir(out, { recursive: true })
          await writeFile(join(out, `${template}-walk-${name}.png`), motionSheet(doc, fitFor(template, view), view.direction, null, { zoom: 4, joints: true }).sheet)
        }
      }
    }
  })

  it('기본 자세 모음, 동작 시작, 편집과 되돌리기, 확정, 다시 열면 같은 시트', async () => {
    const lib = await tempLibrary()
    await ensureMannequinDefaults(lib)
    const id = await startMotion(lib, 'humanoid-walk')
    const items = await listMannequinLibrary(lib)
    expect(items.map((i) => [i.kind, i.id, i.count, i.version])).toEqual([
      ['poses', 'humanoid-poses', 6, null], ['poses', 'quadruped-poses', 5, null], ['motion', id, 6, null]
    ])
    let view = await openLibraryDoc(lib, 'motion', id)
    const doc = view.document as MotionDoc
    const changed: MotionDoc = { ...doc, cuts: doc.cuts.map((c, i) => i === 1 ? { ...c, ms: 200 } : c) }
    await expect(actLibraryDoc(lib, 'motion', id, { type: 'edit', hash: 'old', reason: 'ms', document: changed })).rejects.toThrow('그사이 작업본이 바뀌었습니다')
    await expect(actLibraryDoc(lib, 'motion', id, { type: 'edit', hash: view.hash, reason: 'ms', document: { ...changed, cuts: [] } })).rejects.toThrow('컷은 1–24개입니다')
    view = await actLibraryDoc(lib, 'motion', id, { type: 'edit', hash: view.hash, reason: '컷 2 · 150ms → 200ms', document: changed })
    expect(view.undoReason).toBe('컷 2 · 150ms → 200ms')
    view = await actLibraryDoc(lib, 'motion', id, { type: 'undo', hash: view.hash })
    expect((view.document as MotionDoc).cuts[1].ms).toBe(150)
    view = await actLibraryDoc(lib, 'motion', id, { type: 'redo', hash: view.hash })
    view = await actLibraryDoc(lib, 'motion', id, { type: 'confirm', hash: view.hash })
    expect([view.version, view.confirmWhy]).toEqual([1, '이미 확정한 판입니다.'])
    await expect(actLibraryDoc(lib, 'motion', id, { type: 'confirm', hash: view.hash })).rejects.toThrow('이미 확정한 판입니다.')
    const fit = fitFor('humanoid', VIEWS.quarter)
    const first = motionSheet(view.document as MotionDoc, fit, 'se', null, { zoom: 1, joints: true })
    const again = motionSheet((await readLibraryVersion(lib, 'motion', id, 1)) as MotionDoc, fit, 'se', null, { zoom: 1, joints: true })
    expect(again.sheet.equals(first.sheet)).toBe(true)
    expect(again.json).toEqual(first.json)
  })

  it('기본 자세 모음은 지우지 못하고 복사한 자세 모음은 지울 수 있다', async () => {
    const lib = await tempLibrary()
    const [copy, otherCopy] = await Promise.all([startPoseSet(lib, 'humanoid'), startPoseSet(lib, 'humanoid')])
    expect(copy).not.toBe(otherCopy)
    const original = defaultPoseSet('humanoid')
    const copied = await openLibraryDoc(lib, 'poses', copy)
    expect(copied.document).toEqual({ ...original, name: `${original.name} 사본` })
    await actLibraryDoc(lib, 'poses', copy, { type: 'confirm', hash: copied.hash })
    const items = await listMannequinLibrary(lib, true)
    expect(items.find((item) => item.id === 'humanoid-poses')?.removeWhy).toBe('기본 자세 모음은 지울 수 없습니다.')
    await expect(removeLibraryDoc(lib, 'poses', 'humanoid-poses')).rejects.toThrow('기본 자세 모음')
    await removeLibraryDoc(lib, 'poses', copy)
    await expect(openLibraryDoc(lib, 'poses', copy)).rejects.toThrow()
    await expect(readLibraryVersion(lib, 'poses', copy, 1)).rejects.toThrow()
    expect((await listMannequinLibrary(lib)).map((item) => item.id)).toContain('humanoid-poses')
  })

  it('현재 작업과 보관한 몸 설정에서 쓰는 동작은 메인 저장소에서 지우지 못한다', async () => {
    const lib = await tempLibrary()
    const asset = await createAsset(lib, { kind: 'character', name: '시험 병정', method: 'pixel' })
    asset.meta.rigConfigurations = { active: 1, revision: 0, saved: { 2: { motions: {} } } }
    await saveAssetMeta(asset)
    const model = await startMotion(lib, 'humanoid-walk')
    const copy = await startMotion(lib, 'humanoid-walk')
    const draft = await startMotion(lib, 'humanoid-walk')
    const unused = await startMotion(lib, 'humanoid-walk')
    const stage = assetPaths.stage(configurationRoot(asset, 2), 'motion-walk')
    await writeJsonAtomic(join(stage, 'motion.json'), { model: { motionId: model, version: 1 } })
    await writeJsonAtomic(join(asset.dir, 'motion-look.json'), { copies: [{ id: copy }] })
    await writeJsonAtomic(join(asset.dir, 'motion-drafts.json'), [{ libraryId: draft }])

    const items = await listMannequinLibrary(lib, true)
    for (const id of [model, copy, draft]) {
      expect(items.find((item) => item.id === id)?.removeWhy).toContain('시험 병정')
      await expect(removeLibraryDoc(lib, 'motion', id)).rejects.toThrow('시험 병정')
    }
    expect(items.find((item) => item.id === unused)?.removeWhy).toBeNull()
    await removeLibraryDoc(lib, 'motion', unused)
    await expect(openLibraryDoc(lib, 'motion', unused)).rejects.toThrow()
    await rm(stage, { recursive: true })
    await removeLibraryDoc(lib, 'motion', model)
  })

  it('같은 이름 시트는 바꿀 파일을 먼저 알리고, 바꾸면 옛 컷 PNG가 남지 않는다', async () => {
    const folder = await mkdtemp(join(tmpdir(), 'aixel-sheet-'))
    const human = motionSheet(walk('humanoid'), fitFor('humanoid', VIEWS.side), 'e', null, { zoom: 1, joints: true })
    const quad = motionSheet(walk('quadruped'), fitFor('quadruped', VIEWS.side), 'e', null, { zoom: 1, joints: true })
    expect(await sheetClashes(folder, human)).toEqual({ overwrite: [], remove: [] })
    await writeMotionSheet(folder, human)
    await writeFile(join(folder, '걷기-e', 'memo.txt'), 'mine')
    // Both default walks are named 「걷기」: the 4-cut sheet would land on the 6-cut one.
    await writeFile(join(folder, '걷기-e', '01.png'), human.cuts[0])
    expect(await sheetClashes(folder, quad)).toEqual({
      overwrite: ['걷기-e.png', '걷기-e.json', ...[1, 2, 3, 4].map((n) => `걷기-e/${n}.png`)],
      remove: ['걷기-e/01.png', '걷기-e/5.png', '걷기-e/6.png']
    })
    await writeMotionSheet(folder, quad)
    expect((await readdir(join(folder, '걷기-e'))).sort()).toEqual(['1.png', '2.png', '3.png', '4.png', 'memo.txt'])
    expect((await readdir(folder)).sort()).toEqual(['걷기-e', '걷기-e.json', '걷기-e.png'])
    expect((await readFile(join(folder, '걷기-e.png'))).equals(quad.sheet)).toBe(true)
    expect(JSON.parse(await readFile(join(folder, '걷기-e.json'), 'utf8'))).toEqual(quad.json)
    expect((await readFile(join(folder, '걷기-e', '4.png'))).equals(quad.cuts[3])).toBe(true)
  })

  it('캐릭터 모형은 어느 시점에서나 04 캔버스와 기준점을 쓰고, 밖으로 나간 컷을 알린다', () => {
    const doc = walk('humanoid')
    const poses = doc.cuts.map((_, i) => cutPose(doc, i))
    const canvas = { width: 64, height: 64 }
    const side = { ...fitFor('humanoid', VIEWS.side), scale: 40, ground: { x: 31, y: 60 } }
    for (const view of Object.values(VIEWS)) {
      const fit = { ...side, view: { azimuth: DIRECTION_AZIMUTH[view.direction], elevation: view.elevation } }
      const frame = sheetFrame(fit, poses, canvas)
      expect([frame.width, frame.height, frame.fit.ground]).toEqual([64, 64, { x: 31, y: 60 }])
      const outside = poses.flatMap((pose, i) => {
        const pad = 24, width = canvas.width + 2 * pad, height = canvas.height + 2 * pad
        const padded = { ...fit, ground: { x: fit.ground.x + pad, y: fit.ground.y + pad } }
        const mask = partMask(padded, posedModel(fit, pose), width, height)
        return mask.cells.some((id, index) => {
          const x = index % width, y = Math.floor(index / width)
          return id > 0 && (x < pad || x >= width - pad || y < pad || y >= height - pad)
        }) ? [i] : []
      })
      expect(frame.outside).toEqual(outside)
      expect(motionSheet(doc, fit, view.direction, canvas, { zoom: 1, joints: true }).outside).toEqual(outside)
    }
    // A scale too big for the canvas: every cut reaches past it, and is still drawn on the same canvas.
    const big = sheetFrame({ ...side, scale: 90 }, poses, canvas)
    expect([big.width, big.height, big.outside]).toEqual([64, 64, poses.map((_, i) => i)])
  })

  it('실루엣이 가장자리를 스쳐도 캔버스 밖에 그려지는 칸이 있을 때만 알린다', () => {
    const canvas = { width: 64, height: 64 }
    const fit = { ...fitFor('humanoid', VIEWS.side), scale: 40, ground: { x: 31, y: 52 } }
    const pose = {}
    const left = screenBounds(fit, posedModel(fit, pose)).left
    const brushing = { ...fit, ground: { ...fit.ground, x: fit.ground.x - left - 0.25 } }
    expect(screenBounds(brushing, posedModel(brushing, pose)).left).toBeCloseTo(-0.25)
    expect(sheetFrame(brushing, [pose], canvas).outside).toEqual([])
    const clipping = { ...brushing, ground: { ...brushing.ground, x: brushing.ground.x - 8 } }
    expect(sheetFrame(clipping, [pose], canvas).outside).toEqual([0])
  })

  it('캐릭터의 벌린 팔을 미리보기와 저장 PNG에 같은 칸과 잘림으로 그린다', () => {
    const doc = walk('humanoid')
    const fit = {
      ...fitFor('humanoid', { direction: 's', elevation: 0 }),
      scale: 40, ground: { x: 16, y: 61 }, rest: { 'arm_r_up.spread': 90 }
    }
    const canvas = { width: 32, height: 64 }
    const ground = motionGround(doc)
    const raw = doc.cuts.map((_, i) => motionPose(fit, doc, i))
    expect(sheetFrame(fit, raw, canvas, ground).outside).toEqual([])

    const onSheet = motionForSheet(doc, fit, canvas)
    const poses = doc.cuts.map((_, i) => motionPose(fit, onSheet, i))
    const guide = sheetFrame(fit, poses, canvas, ground)
    const saved = motionSheet(doc, fit, 's', canvas, { zoom: 1, joints: false })
    expect(guide.outside).toEqual([0, 1, 2, 3, 4, 5])
    expect(saved.outside).toEqual(guide.outside)
    saved.cuts.forEach((png, i) => {
      expect(decodePng(png).data).toEqual(cutRgba(guide.fit, poses[i], guide.width, guide.height, false, ground))
    })
  })
})
