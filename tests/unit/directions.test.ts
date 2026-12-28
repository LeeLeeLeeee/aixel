import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import { exportStageOf } from '../../src/core/stages/kinds'
import { writeExportBundle } from '../../src/core/exportBundle'
import { writeJsonAtomic } from '../../src/core/fsx'
import { createLibrary, openLibrary, readCharacterElevation, saveCharacterElevation } from '../../src/core/library'
import { actLibraryDoc, openLibraryDoc, startMotion } from '../../src/core/mannequinLibrary'
import { registerBuiltinMethods } from '../../src/core/methods'
import type { InputRef } from '../../src/core/stage'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
import { guideImage, initialFit, mannequinLayer } from '../../src/core/methods/pixel/mannequin'
import { findRigLayer, setPartJoinedPoint } from '../../src/core/methods/pixel/rigChanges'
import { alignDirectionJoints, pairedPart, applyDirectionJoints, shiftedDirectionCut } from '../../src/core/methods/pixel/directionJoints'
import { skeletonFromModel } from '../../src/core/methods/pixel/mannequinRig'
import { blankImage, decodePng, encodePng, paste, pixelAt, setPixel, type Rgba } from '../../src/core/png'
import { BODY_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { documentHash, StageStore } from '../../src/core/stage'
import { acceptPixelStage, confirmStage, createCharacter, listStages, openStage, prepareStageRun, runPixelStage } from '../../src/core/stages'
import { basisColorOwners, runDirectionParts, directionPartsInputs, directionGuide, directionPlacements, flipNotice, legacyDirectionPlacements, nearSides } from '../../src/core/stages/directionParts'
import { completeRigStageCli, prepareRigStageCli } from '../../src/core/stages/rigStageCli'
import { createModelMotion, planFromModel } from '../../src/core/stages/modelMotion'
import { poseContext } from '../../src/core/stages/motionPose'
import { findMotions, openMotion, readMotion } from '../../src/core/stages/motions'
import { assetGameState, sendToGame } from '../../src/core/sendToGame'
import { body, pixelDocument } from '../../src/core/stages/pictures'
import { buildRigMotion, MODEL_MOTION_NOTICES } from '../../src/core/stages/rigMotion'
import { readPinned, versionRef } from '../../src/core/stages/state'
import { motionFit } from '../../src/shared/bodyMotion'
import { fitFacing, MANNEQUIN_STAGE, type MannequinFit } from '../../src/shared/mannequin'
import { opaqueBox } from '../../src/shared/mannequinHandles'
import { posedModel, screenBounds } from '../../src/shared/mannequinModel'
import type { Direction } from '../../src/shared/rig'
import type { MotionDoc } from '../../src/shared/mannequinMotion'
import { DIRECTION_WORDS, directionSetWhy, DIRECTIONS_STAGE, partsStageDirection, withFlips } from '../../src/shared/rig'
import { EditorSession } from '../../src/main/editorService'
import { colorsOf, seedTouch } from '../fixtures/rigCharacter'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const options = { resourceRoot: resolve(__dirname, '../..'), pythonPath }

function filled(top: number, bottom: number, left = 26, right = 37) {
  const image = blankImage(64, 64)
  for (let y = top; y <= bottom; y++) for (let x = left; x <= right; x++) setPixel(image, x, y, '#c0602e')
  return image
}

function box(): Rgba {
  const image = blankImage(64, 64)
  for (let y = 8; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(image, x, y, '#c0602e')
  return image
}

const QUARTER = { azimuth: 315, elevation: 30 }
const quarterFit = (): MannequinFit => ({ ...initialFit('humanoid', QUARTER, box()), rest: {} })

it.each([
  ['top', { x: 0, y: -5 }],
  ['side', { x: 6, y: 1 }],
  ['quarter', { x: -4, y: -4 }]
] as const)('%s: 08은 색 경계가 분명한 관절만 옮기고 가려진 관절을 알린다', (_, delta) => {
  const picture = blankImage(32, 24)
  const mask = Array.from({ length: 24 }, () => Array<number>(32).fill(-1))
  const visible: [number, number][] = []
  const x0 = 12
  for (let y = 8; y < 13; y++) for (let x = x0; x < x0 + 5; x++) {
    mask[y][x] = 0
    visible.push([x, y])
    setPixel(picture, x, y, '#c0602e')
  }
  for (const [x, y] of visible) setPixel(picture, x + delta.x, y + delta.y, '#22bb88')
  const point = { x: x0 + 2, y: 10 }
  const skeleton: ReturnType<typeof skeletonFromModel> = {
    body: 'biped', groundY: 22, height: 28, slots: [], ik: {}, rest: null,
    bones: [
      { id: 'near', parent: 'root', partId: 'near', pivot: point, radius: 2, side: 'near' },
      { id: 'far', parent: 'root', partId: 'far', pivot: point, radius: 2, side: 'far' }
    ],
    tips: { near: { x: point.x, y: 12 } }
  }
  const cut = { mask, parts: ['near', 'far'], silhouettes: { near: visible, far: visible } }
  const owners = new Map([['#22bb88', 'near'], ['#c0602e', 'root']])
  const fit = alignDirectionJoints(cut, skeleton, picture, owners)
  expect(fit).toEqual({ shifts: { near: delta }, review: ['far'] })
  applyDirectionJoints(skeleton, fit.shifts)
  expect(skeleton.bones.map(({ pivot }) => pivot)).toEqual([{ x: point.x + delta.x, y: point.y + delta.y }, point])
  expect(skeleton.tips.near).toEqual({ x: point.x + delta.x, y: 12 + delta.y })
  const movedCut = shiftedDirectionCut(cut, skeleton, picture, fit.shifts, owners)
  expect(movedCut.mask[point.y][point.x]).toBe(-1)
  expect(movedCut.mask[8 + delta.y][x0 + delta.x]).toBe(0)
  const empty = alignDirectionJoints(cut, skeleton, picture, new Map())
  expect(empty).toEqual({ shifts: {}, review: ['near', 'far'] })
})

it.each([false, true])('좌우 같은 색은 각각의 근거가 있을 때만 맞춘다 (%s)', (separate) => {
  const picture = blankImage(48, 32)
  const mask = Array.from({ length: 32 }, () => Array<number>(48).fill(-1))
  const parts = ['arm_l', 'arm_r', 'ear']
  const silhouettes: Record<string, [number, number][]> = { arm_l: [], arm_r: [] }
  const bones = parts.map((id, i) => ({
    id, partId: id, parent: 'root', pivot: { x: 12 + i * 16, y: 16 }, radius: 2
  }))
  for (const [i, { id, pivot }] of bones.slice(0, 2).entries()) {
    for (let y = 14; y < 19; y++) for (let x = pivot.x - 2; x <= pivot.x + 2; x++) {
      mask[y][x] = i
      silhouettes[id].push([x, y])
      setPixel(picture, x + (separate ? 0 : 20 - pivot.x), y - 5, '#22bb88')
    }
  }
  const skeleton = { body: 'biped' as const, groundY: 30, height: 56, bones, tips: {}, ik: {}, rest: null }
  expect(alignDirectionJoints({ mask, parts, silhouettes }, skeleton, picture, new Map([['#22bb88', 'arm_side']]))).toEqual(
    separate ? { shifts: { arm_l: { x: 0, y: -5 }, arm_r: { x: 0, y: -5 } }, review: ['ear'] }
      : { shifts: {}, review: ['arm_l', 'arm_r', 'ear'] }
  )
})

it('512×512 보정은 이동 후보마다 실루엣의 모든 칸을 다시 세지 않는다', () => {
  const picture = blankImage(512, 512)
  const mask = Array.from({ length: 512 }, () => Array<number>(512).fill(-1))
  const parts = Array.from({ length: 16 }, (_, i) => `part-${i}`)
  const owners = new Map<string, string>()
  const silhouettes: Record<string, [number, number][]> = {}
  const bones = parts.map((id, i) => {
    const x0 = (i % 4) * 128
    const y0 = Math.floor(i / 4) * 128
    const color = `#2200${i.toString(16).padStart(2, '0')}`
    owners.set(color, id)
    const cells: [number, number][] = []
    for (let y = y0; y < y0 + 128; y++) for (let x = x0; x < x0 + 128; x++) {
      mask[y][x] = i
      cells.push([x, y])
      if (x + 5 < 512) setPixel(picture, x + 5, y, color)
    }
    silhouettes[id] = cells
    return { id, partId: id, parent: 'root', pivot: { x: x0 + 64, y: y0 + 64 }, radius: 2 }
  })
  const skeleton = { body: 'biped' as const, groundY: 511, height: 512, bones, tips: {}, ik: {}, rest: null }
  const start = performance.now()
  const fit = alignDirectionJoints({ mask, parts, silhouettes }, skeleton, picture, owners)
  const elapsed = performance.now() - start
  console.info(`512×512 / 16 parts: ${elapsed.toFixed(1)} ms`)
  expect(fit.shifts['part-0']).toEqual({ x: 5, y: 0 })
  expect(elapsed).toBeLessThan(1200)
})

describe('여러 방향의 바탕 (M10f)', () => {
  it('엎드린 몸의 옆 치우침은 새 방향의 키에 넣지 않고 기준 모형에는 남긴다', () => {
    const picture = filled(15, 62, 9, 54)
    const fit: MannequinFit = {
      template: 'crawler', templateVersion: 1, view: QUARTER, scale: 42, ground: { x: 30, y: 55 }, extras: [],
      body: { length: 0.75, belly: 0.19, headSize: 0.25, load: 0.23 },
      rest: { 'belly_front.x': -0.14, 'belly_front.z': -0.07, 'head.nod': 11, 'head.y': 0.05 },
      joints: { head: { x: 0.03, y: 0.05, z: 0 } }
    }
    const before = structuredClone(fit)
    const result = directionPlacements(fit, 'se', ['ne', 'nw', 'sw'], picture)
    expect(result.sw!.target.height).toBe(48)
    expect(result.ne!.target.height).toBe(result.nw!.target.height)
    expect(result.ne!.target.height).toBeGreaterThan(48)
    expect(result.ne!.fit!.joints.head).toEqual({ x: 0, y: 0.05, z: 0 })
    expect(result.ne!.fit!.rest['belly_front.z']).toBe(-0.07)
    expect(result.ne!.fit!.rest['head.y']).toBe(0.05)
    const low = directionPlacements(fit, 'se', ['ne'], picture, true).ne!.fit!
    expect(low.rest['head.y']).toBeUndefined()
    const guide = directionGuide(low, picture, 1, true)!
    expect(guide.near).not.toContain('팔')
    expect(guide.picture.data).not.toEqual(directionGuide(low, picture, 1)!.picture.data)
    expect(fit).toEqual(before)
  })

  it('그리지 않은 거울 방향만 뒤집기로 채운다', () => {
    expect(withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} }).flip).toEqual({ sw: 'se', nw: 'ne' })
    expect(withFlips({ set: 'quarter', base: 'se', drawn: {}, flip: { nw: 'ne' } }).flip).toEqual({ sw: 'se' })
    expect(withFlips({ set: 'top-down', base: 'e', drawn: { s: 'a', n: 'b' }, flip: {} }).flip).toEqual({ w: 'e' })
    expect(withFlips({ set: 'top-down', base: 's', drawn: { e: 'a' }, flip: {} }).flip).toEqual({ w: 'e' })
  })

  it('쿼터뷰 부위 캐릭터는 모형이 있을 때만 방향 세트를 붙인다', () => {
    const quarterGame = { view: 'top' as const, camera: 'quarter' as const }
    expect(directionSetWhy(quarterGame, true, 'quarter')).toContain('모형 단계')
    expect(directionSetWhy(quarterGame, true, 'quarter', true)).toBeNull()
    expect(partsStageDirection('08-parts-ne')).toBe('ne')
    expect(partsStageDirection('08-parts-up')).toBeNull()
    expect(partsStageDirection('06-parts')).toBeNull()
  })

  it('모형을 방향으로 돌리면 방위각만 바뀐다', () => {
    const fit = quarterFit()
    expect(fitFacing(fit, 'se', 'ne').view).toEqual({ azimuth: 225, elevation: 30 })
    expect(fitFacing(fit, 'se', 'sw').view).toEqual({ azimuth: 45, elevation: 30 })
    expect(fitFacing({ ...fit, view: { azimuth: 300, elevation: 40 } }, 'se', 'ne').view).toEqual({ azimuth: 210, elevation: 40 })
    expect(fitFacing(fit, 'se', 'ne').scale).toBe(fit.scale)
  })

  const sora = (picture: Rgba): MannequinFit => ({
    ...initialFit('humanoid', { azimuth: 0, elevation: 50 }, picture),
    body: { head: 0.216, limb: 0.072, leg: 0.384, torso: 0.27, arm: 0.336 },
    rest: { 'leg_l_up.spread': 17, 'leg_r_up.spread': 17, 'arm_l_up.spread': 90, 'arm_r_up.spread': 90 },
    scale: 50.163, ground: { x: 32.001, y: 58.808 }
  })
  const quad = (picture: Rgba): MannequinFit => ({
    ...initialFit('quadruped', { azimuth: 270, elevation: 50 }, picture),
    scale: 26, ground: { x: 32, y: 60 }
  })
  const silhouette = (fit: MannequinFit) => guideImage(fit, fit.rest, 64, 64, { joints: false })
  const southFit = {
    ...quad(box()), view: { azimuth: 0, elevation: 50 }, scale: 20, ground: { x: 32, y: 50 }
  }
  const southPicture = silhouette(southFit)
  const costume = [192, 96, 46, 255]
  for (let i = 0; i < southPicture.data.length; i += 4) {
    if (southPicture.data[i + 3]) southPicture.data.set(costume, i)
  }

  const cases = [
    { name: '소라 탑뷰 n: 59행 가이드를 발 줄 62에 맞춘다', picture: filled(15, 62), model: sora(filled(15, 62)), base: 's', direction: 'n', originalBottom: 59, rows: [17, 62], guideTop: 26, scale: 'keep' },
    { name: '탑뷰 네발 s: 발 줄 30 위에 맞게 줄인다', picture: filled(1, 30, 1, 58), model: quad(filled(1, 30)), base: 'e', direction: 's', rows: [1, 30], guideTop: null, scale: 'shrink' },
    { name: '탑뷰 네발 s: 꼬리 위에 머리 여백을 더하지 않는다', picture: filled(33, 62, 1, 58), model: quad(filled(33, 62)), base: 'e', direction: 's', rows: [14, 62], guideTop: 14, scale: 'keep' },
    { name: '탑뷰 네발 e: 회전하면 목표도 짧아진다', picture: southPicture, model: southFit, base: 's', direction: 'e', rows: [43, 58], guideTop: 43, scale: 'keep', shorter: true },
    { name: '쿼터뷰 ne: 발 줄 30 위에 모자까지 맞게 줄인다', picture: filled(1, 30), model: { ...quarterFit(), scale: 40 }, base: 'se', direction: 'ne', rows: [1, 30], guideTop: 11, scale: 'shrink', hat: true }
  ] as const

  it('소라 탑뷰 e: 벌린 팔다리는 키에 넣지 않아 정면과 키가 같다 (W166)', () => {
    const model = sora(box())
    const picture = silhouette(model)
    expect(opaqueBox(picture)).toMatchObject({ top: 24, bottom: 62 })
    const rows = (name: 'e' | 'n') => directionPlacements(model, 's', ['e', 'n'], picture)[name]!.target
    // The far hand would reach 11 rows higher.
    expect(Math.abs(rows('e').height - 39)).toBeLessThanOrEqual(1)
    expect(rows('n')).toMatchObject({ height: 37, bottom: 63 })
    for (let y = 15; y < 24; y++) {
      for (let x = 30; x <= 33; x++) setPixel(picture, x, y, '#c0602e')
    }
    expect(Math.abs(rows('e').height - 48)).toBeLessThanOrEqual(1)
    expect(rows('n')).toMatchObject({ height: 46, bottom: 63 })
  })

  it.skipIf(!pythonPath).each(cases)('$name', async ({ picture, model, base, direction, scale, ...example }) => {
    const projection = fitFacing(model, base, direction)
    if ('originalBottom' in example) expect(opaqueBox(silhouette(projection))!.bottom).toBe(example.originalBottom)
    if ('shorter' in example) {
      expect(opaqueBox(picture)).toMatchObject({ top: 24, bottom: 58 })
      expect(opaqueBox(silhouette(projection))).toMatchObject({ top: 36, bottom: 51 })
    }
    const root = await mkdtemp(join(tmpdir(), 'aixel-direction-placement-'))
    try {
      registerBuiltinMethods()
      await createLibrary(root)
      const set = base === 'se' ? 'quarter' : 'top-down'
      await writeJsonAtomic(join(root, 'profiles', 'game.json'), {
        schemaVersion: 1, gameId: 'game', version: 1, view: 'top', camera: set, referenceHeight: 48,
        tileSize: null, palette: null, style: null, characters: [], items: []
      })
      const { asset } = await createCharacter(root, {
        name: '방향 배치', request: '기준 그림을 다른 쪽에서 보기', gameId: 'game',
        partRig: model.template === 'quadruped' ? 'quadruped' : 'biped', mannequin: true, directionSet: set
      })
      const target = (stageId: string) => ({ root, assetId: asset.meta.assetId, stageId })
      await seedTouch(asset, picture)
      const modelStore = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
      await openStage(target(MANNEQUIN_STAGE))
      const draft = await modelStore.readDraft()
      const found = mannequinLayer(draft.document)!
      await modelStore.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: model as never }] })
      const modelVersion = await modelStore.commitVersion('human')
      const baseStore = new StageStore<PixelDocument>(asset, '06-parts')
      const baseDoc = pixelDocument(64, 64, colorsOf(picture), await asset.blobs.put(encodePng(picture), 'png'))
      await baseStore.createDraft(baseDoc, 'human', { inputs: [versionRef(asset, modelVersion)], startedFrom: null })
      await baseStore.commitVersion('human')

      const prepared = await prepareStageRun({
        target: target(DIRECTIONS_STAGE),
        worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } },
        task: { kind: 'stage', directions: [direction] }, seenDraftHash: null
      }, options)
      const dir = join(root, 'request')
      const request = await prepareRigStageCli(prepared, dir)
      if (!request || !('followUp' in request)) throw new Error('바로 그리는 요청이 아님')
      const { target: rows, fit } = directionPlacements(model, base, [direction], picture)[direction]!
      const fitModel = fit!
      const baseBox = opaqueBox(picture)!
      const top = rows.bottom - rows.height
      const bottom = baseBox.bottom
      expect(rows.bottom).toBe(bottom + 1)
      expect([top, bottom]).toEqual(example.rows)
      if (scale === 'shrink') expect(fitModel.scale).toBeLessThan(model.scale)
      else expect(fitModel.scale).toBe(model.scale)
      expect(request).toMatchObject({ direct: true, write: true, command: expect.arrayContaining([dir, 'direct_look']) })
      expect(request.prompt).toContain(`맨 위 ${top}줄, 바닥 줄 ${bottom}`)
      expect(request.prompt).toContain('줄이지 않습니다')
      const guide = decodePng(await readFile(join(dir, 'pose-1.png')))
      expect(guide.width).toBe(64 * 8)
      const bounds = opaqueBox(guide)!
      expect(bounds.top).toBeGreaterThanOrEqual(top * 8)
      expect(bounds.bottom).toBe((bottom + 1) * 8 - 1)

      // The guide's silhouette as the AI's picture: it is taken as it is.
      const turnedPicture = silhouette(fitModel)
      for (let i = 0; i < turnedPicture.data.length; i += 4) {
        if (turnedPicture.data[i + 3]) turnedPicture.data.set(costume, i)
      }
      const modelTop = opaqueBox(turnedPicture)!.top
      if (example.guideTop !== null) expect(modelTop).toBe(example.guideTop)
      // Add the part of the character art that extends above the model, as a hat would.
      const topX = Array.from({ length: 64 }, (_, x) => x).find((x) => turnedPicture.data[(modelTop * 64 + x) * 4 + 3])!
      for (let y = top; y < modelTop; y++) setPixel(turnedPicture, topX, y, '#c0602e')
      if ('hat' in example) {
        for (let x = topX - 2; x <= topX + 2; x++) setPixel(turnedPicture, x, modelTop - 1, '#c0602e')
        for (let x = topX - 1; x <= topX + 1; x++) setPixel(turnedPicture, x, top, '#c0602e')
      }
      const answer = join(dir, 'out', 'cut-1.png')
      await mkdir(join(dir, 'out'), { recursive: true })
      const floating = blankImage(64, 64)
      paste(floating, turnedPicture, 0, -3)
      await writeFile(answer, encodePng(floating))
      expect(await request.followUp()).toContain(`바닥 줄(${bottom})보다 3줄 떠 있음`)
      await writeFile(answer, encodePng(turnedPicture))
      expect(await request.followUp()).toBeNull()
      const document = (await completeRigStageCli(prepared, dir, null, () => {}))!
      expect(encodePng(await renderFrame(document, { blobs: asset.blobs }, `dir-${direction}`, BODY_KINDS))).toEqual(encodePng(turnedPicture))
      await acceptPixelStage(prepared, { document, checks: [], proposals: [], skipped: [] }, 'r-direction')
      const view = await openStage(target(DIRECTIONS_STAGE))
      const edit = (frameId: string) => prepareStageRun({
        target: target(DIRECTIONS_STAGE), worker: prepared.worker,
        task: { kind: 'redo', redo: { kind: 'painted', reason: '모자', cells: [{ x: 32, y: 16 }] } },
        editorSelection: { frameId, layerId: 'generated-directions' }, seenDraftHash: view.draft!.documentHash
      }, options)
      await expect(edit('mirrored')).rejects.toThrow(/직접 그린 방향/)
      const partial = await edit(`dir-${direction}`)
      expect(partial.aiDraft).toEqual({ from: 'draft' })
      expect(await prepareRigStageCli(partial, dir)).toBeNull()
      expect(await completeRigStageCli(partial, dir, null, () => {})).toBeNull()
      const check = await prepareStageRun({
        target: target(DIRECTIONS_STAGE), worker: { type: 'app', job: 'script', name: '방향 검사' },
        task: { kind: 'check', question: '방향 검사' }, seenDraftHash: view.draft!.documentHash
      }, options)
      const checked = await runPixelStage(check, join(root, 'check'))
      expect(JSON.parse(await readFile(join(root, 'check', 'targets.json'), 'utf8'))).toEqual({ [direction]: rows })
      expect(checked.checks).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: `${direction}-height`, ok: true }),
        expect.objectContaining({ id: `${direction}-ground`, ok: true })
      ]))
      if ('hat' in example) {
        const hiddenFace = { ...check, asset: {
          ...check.asset, meta: { ...check.asset.meta, composition: { range: 'full', face: 'absent' } as const }
        } }
        const review = await prepareRigStageCli(hiddenFace, join(root, 'hidden-face-review'))
        expect(review?.prompt).toMatch(/눈.*코.*입/)
        const store = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
        const original = await store.readDraft()
        const frameId = original.document.directions!.drawn[direction]!
        const layer = original.document.layers.find((layer) => layer.kind === 'pixel' && layer.cels[frameId])
        if (layer?.kind !== 'pixel') throw new Error('방향 그림 레이어 없음')
        const cells = [bottom - 1, bottom].flatMap((y) => Array.from({ length: turnedPicture.width }, (_, x) => {
          const before = pixelAt(turnedPicture, x, y)
          return before ? [{ x, y, before, after: null }] : []
        }).flat())
        const editor = await EditorSession.open(root, asset.meta.assetId, DIRECTIONS_STAGE)
        await editor.act({ type: 'cells', layerId: layer.id, frameId, cells })
        const changed = await openStage(target(DIRECTIONS_STAGE))
        const floor = { id: `${direction}-ground`, ok: false, level: 'block', text: expect.stringMatching(/30.*28|28.*30/) }
        expect(changed.checks?.checks).toContainEqual(expect.objectContaining(floor))
        await expect(confirmStage(target(DIRECTIONS_STAGE), changed.draft!.documentHash)).rejects.toThrow(/30.*28/)
        const recheck = await prepareStageRun({
          target: target(DIRECTIONS_STAGE), worker: { type: 'app', job: 'script', name: '방향 검사' },
          task: { kind: 'check', question: '방향 검사' }, seenDraftHash: changed.draft!.documentHash
        }, options)
        expect((await runPixelStage(recheck, join(root, 'recheck'))).checks).toContainEqual(expect.objectContaining(floor))
        await editor.undo()
        expect((await store.readDraft()).document).toEqual(original.document)
      }
      await confirmStage(target(DIRECTIONS_STAGE), (await openStage(target(DIRECTIONS_STAGE))).draft!.documentHash)
      const directionVersion = (await new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE).latestVersion())!
      expect(directionVersion.document.directions?.placements?.[direction]).toEqual({ target: rows, fit: fitModel })
      const parts = await directionPartsInputs(asset, [versionRef(asset, directionVersion)], direction)
      expect(parts.fit).toEqual(fitModel)
      expect(parts.picture).toEqual(turnedPicture)
      expect(parts.groundY).toBe(bottom)
      const run = await prepareStageRun({
        target: target(`08-parts-${direction}`), worker: { type: 'app', job: 'script', name: '부위' },
        task: { kind: 'stage' }, seenDraftHash: null
      }, options)
      const cut = await runPixelStage(run, join(root, 'parts'))
      expect(cut.checks.find(({ id }) => id === 'recompose')).toMatchObject({ ok: true })
      expect(await body(asset, cut.document)).toEqual(turnedPicture)
      expect(rigIn(cut.document).skeleton!.groundY).toBe(bottom)
      if (direction === 'n') {
        const store = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
        const legacy = structuredClone(directionVersion.document)
        delete legacy.directions!.placements
        await store.replaceDraft(legacy, 'human', { inputs: [], startedFrom: null }, await store.readDraft())
        const unpinned = await store.commitVersion('human')
        await expect(directionPartsInputs(asset, [versionRef(asset, unpinned)], direction))
          .rejects.toThrow('07에서 이 방향을 다시 요청하고 확정해 주세요')
      }
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 60_000)

  it('가까운 쪽 팔다리를 투영 깊이로 말한다', () => {
    const fit = quarterFit()
    expect(nearSides(fitFacing(fit, 'se', 'se'))).toEqual(['오른팔(오른 위팔)', '오른다리(오른 허벅지)'])
    expect(nearSides(fitFacing(fit, 'se', 'sw'))).toEqual(['왼팔(왼 위팔)', '왼다리(왼 허벅지)'])
  })
})

const walk = (doc: MotionDoc): MotionDoc => ({
  ...doc, name: '걷기', loop: true, travel: 0, hit: null,
  cuts: [1, 2].map((n) => ({ id: `c${n}`, label: `컷 ${n}`, ms: 120 + n * 10 })),
  keys: { c1: { pose: { 'arm_r_up.raise': 20, 'arm_l_up.raise': -20 }, ease: 'step' }, c2: { pose: { 'arm_r_up.raise': -20, 'arm_l_up.raise': 20 }, ease: 'step' } }
})

describe.each([
  { name: '탑뷰', view: { azimuth: 90, elevation: 50 } },
  { name: '옆모습', view: { azimuth: 90, elevation: 0 } },
  { name: '쿼터뷰', view: QUARTER }
])('$name 모형의 뼈 끝', ({ view }) => {
  it.each([
    ['humanoid', 'biped', 'hand_r'],
    ['quadruped', 'quadruped', 'fl_r_foot']
  ] as const)('%s: 주 관절과 같은 변위만큼 옮긴다', (template, bodyKind, joint) => {
    const picture = box()
    const skeleton = skeletonFromModel(initialFit(template, view, picture), bodyKind, picture)
    const bone = skeleton.bones.find(({ id }) => id === joint)!
    const before = bone.pivot
    const tip = skeleton.tips[joint]
    const dx = Math.max(before.x, tip.x) < 63 ? 1 : -1
    const dy = Math.max(before.y, tip.y) < 63 ? 1 : -1
    const after = { x: before.x + dx, y: before.y + dy }
    const doc = pixelDocument(64, 64, colorsOf(picture))
    doc.layers = [{
      kind: 'rig-part', id: 'rig', visible: true, name: '부위', shapes: [], frames: {}, skeleton,
      parts: [{ id: bone.partId, name: joint, joint, parent: null, anchor: before, pivot: before }]
    }]
    const changes = setPartJoinedPoint(doc, 'rig', bone.partId, { before, after, syncJoint: true })
    expect(changes).toEqual([expect.objectContaining({
      type: 'value', path: ['layers', 0],
      after: expect.objectContaining({
        skeleton: expect.objectContaining({
          tips: { ...skeleton.tips, [joint]: { x: tip.x + dx, y: tip.y + dy } },
          rest: skeleton.rest
        })
      })
    })])
  })
})

const rigIn = (doc: PixelDocument): RigPartLayer => findRigLayer(doc)!

/**
 * A quarter-view biped whose 04 is its model's own picture at se: 모형, 05 and 06 from the model, a 07 whose ne picture is
 * the model turned to ne (as a drawing would be), then 08 부위(ne), a model motion in both directions and the export.
 */
describe.skipIf(!pythonPath)('쿼터뷰 두발: 07 → 08 → 방향 동작 → 내보내기 (M10f)', () => {
  let root: string
  let assetId: string
  const target = (stageId: string) => ({ root, assetId, stageId })

  beforeAll(async () => {
    registerBuiltinMethods()
    root = await mkdtemp(join(tmpdir(), 'aixel-m10f-'))
    await createLibrary(root)
    await import('../../src/core/fsx').then(({ writeJsonAtomic }) => writeJsonAtomic(join(root, 'profiles', 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
      palette: null, style: null, characters: [], items: []
    }))
    const { asset } = await createCharacter(root, { name: '쿼터 두발', request: '오른쪽 아래를 보는 사람', gameId: 'q', partRig: 'biped', mannequin: true, directionSet: 'quarter' })
    assetId = asset.meta.assetId
    const fit = quarterFit()
    const picture = guideImage(fit, fit.rest, 64, 64, { joints: false })
    const colors = new Set<string>()
    for (const p of [picture, guideImage(fitFacing(fit, 'se', 'ne'), fit.rest, 64, 64, { joints: false })]) {
      for (let i = 0; i < p.data.length; i += 4) if (p.data[i + 3]) colors.add(`#${[0, 1, 2].map((c) => p.data[i + c].toString(16).padStart(2, '0')).join('')}`)
    }
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(64, 64, [...colors], await asset.blobs.put(encodePng(picture), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    const model = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    await openStage(target(MANNEQUIN_STAGE))
    const draft = await model.readDraft()
    const found = mannequinLayer(draft.document)!
    await model.saveEdit({ author: 'human', reason: '자세', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers', found.index, 'mannequin'], before: found.layer.mannequin as never, after: fit as never }] })
    await confirmStage(target(MANNEQUIN_STAGE), (await openStage(target(MANNEQUIN_STAGE))).draft!.documentHash)
    for (const id of ['05-joints', '06-parts']) {
      const prepared = await prepareStageRun({ target: target(id), worker: { type: 'app', job: 'script', name: '관절' }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
      const dir = await mkdtemp(join(tmpdir(), `aixel-m10f-${id}-`))
      await acceptPixelStage(prepared, await runPixelStage(prepared, dir), `r-${id}`)
      await confirmStage(target(id), (await openStage(target(id))).draft!.documentHash)
    }
  }, 600_000)

  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('07을 확정하면 그린 방향마다 부위가 생기고, 08은 07 그림을 칸 그대로 나눈다', async () => {
    const asset = await openAsset(await openLibrary(root), assetId)
    const parts = await new StageStore<PixelDocument>(asset, '06-parts').latestVersion()
    const fit = quarterFit()
    const ne = guideImage(fitFacing(fit, 'se', 'ne'), fit.rest, 64, 64, { joints: false })
    const doc = pixelDocument(64, 64, parts!.document.palette)
    doc.frames = [{ id: 'dir-ne', durationMs: 100 }]
    doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: { 'dir-ne': { image: await asset.blobs.put(encodePng(ne), 'png'), x: 0, y: 0, z: 0 } } }]
    doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'dir-ne' }, flip: {} })
    const store = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
    await store.createDraft(doc, 'human', { inputs: [versionRef(asset, parts!)], startedFrom: null })
    await confirmStage(target(DIRECTIONS_STAGE), (await openStage(target(DIRECTIONS_STAGE))).draft!.documentHash)
    expect((await openAsset(await openLibrary(root), assetId)).meta.directionParts).toEqual(['ne'])
    const listed = await listStages({ root, assetId })
    expect(listed.graph.stages.at(-1)).toMatchObject({ id: '08-parts-ne', label: '부위(오른쪽 위)', inputs: [DIRECTIONS_STAGE, MANNEQUIN_STAGE] })

    const prepared = await prepareStageRun({ target: target('08-parts-ne'), worker: { type: 'app', job: 'script', name: '부위' }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath })
    const input = await directionPartsInputs(asset, prepared.inputs, 'ne')
    expect(input.fit).toEqual(legacyDirectionPlacements(fit, 'se', ['ne'], await body(asset, parts!.document)).ne?.fit)
    const dir = await mkdtemp(join(tmpdir(), 'aixel-m10f-08-'))
    await acceptPixelStage(prepared, await runPixelStage(prepared, dir), 'r-08')
    const view = await openStage(target('08-parts-ne'))
    const recompose = view.checks!.checks.find(({ id }) => id === 'recompose')!
    expect(recompose).toMatchObject({ ok: true, amount: '0픽셀' })
    const layer = rigIn((await new StageStore<PixelDocument>(asset, '08-parts-ne').readDraft()).document)
    // Joints come from the model turned to ne. Facing ne, the right side points se, toward the camera.
    expect(layer.skeleton!.bones.find(({ id }) => id === 'arm_r_up')!.side).toBe('near')
    expect(layer.skeleton!.bones.find(({ id }) => id === 'arm_l_up')!.side).toBe('far')
    expect(layer.parts.length).toBeGreaterThan(8)
    const again = await prepareStageRun({ target: target('08-parts-ne'), worker: prepared.worker, task: { kind: 'stage' }, seenDraftHash: view.draft!.documentHash }, { pythonPath })
    const old = rigIn(again.draft!.document).skeleton!
    old.groundY = layer.skeleton!.groundY - 1
    old.bones.find(({ id }) => id === 'arm_r_up')!.pivot.x++
    const rebuilt = await runPixelStage(again, await mkdtemp(join(root, 'rebuild-')))
    expect(rigIn(rebuilt.document).skeleton!.bones).toEqual(old.bones)
    expect(rigIn(rebuilt.document).skeleton!.groundY).toBe(layer.skeleton!.groundY)
    const stage = new StageStore<PixelDocument>(asset, '08-parts-ne')
    const session = await EditorSession.open(root, assetId, stage.stageId)
    const original = (await stage.readDraft()).document
    const foot = layer.parts.find(({ joint }) => joint === 'foot_l')!
    const leg = layer.skeleton!.ik.leg_l
    const tip = layer.skeleton!.tips.foot_l
    expect(tip).toBeDefined()
    const movedTip = { x: tip.x + 4, y: tip.y - 2 }
    expect(leg.end).toEqual(foot.pivot)
    const after = { x: foot.anchor.x + 4, y: foot.anchor.y - 2 }
    const move = { type: 'rigPoint' as const, partId: foot.id, before: foot.anchor, after }
    await session.act({ ...move, which: 'both' })
    const edited = (await stage.readDraft()).document
    const editedRig = rigIn(edited)
    const bones = layer.skeleton!.bones.map((bone) => bone.id === foot.joint ? { ...bone, pivot: after } : bone)
    const ik = { ...layer.skeleton!.ik, leg_l: { ...leg, end: after } }
    const tips = { ...layer.skeleton!.tips, foot_l: movedTip }
    expect(editedRig.skeleton).toEqual({ ...layer.skeleton, bones, ik, tips })
    expect(editedRig.parts.find(({ id }) => id === foot.id)).toMatchObject({ anchor: after, pivot: after })
    expect(editedRig.shapes.map(({ image, dither }) => ({ image, dither })))
      .toEqual(layer.shapes.map(({ image, dither }) => ({ image, dither })))
    expect(editedRig.frames).toEqual(layer.frames)
    await session.undo()
    expect((await stage.readDraft()).document).toEqual(original)
    await session.redo()
    expect((await stage.readDraft()).document).toEqual(edited)

    await session.undo()
    await session.act({ ...move, which: 'anchor' })
    const splitRig = rigIn((await stage.readDraft()).document)
    expect(splitRig.parts.find(({ id }) => id === foot.id)).toMatchObject({ anchor: after, pivot: foot.pivot })
    expect(splitRig.skeleton).toEqual(layer.skeleton)
    await session.undo()
    const separateEnd = { x: leg.end.x + 1, y: leg.end.y }
    await session.act({ type: 'rigJoint', kind: 'end', name: 'leg_l', before: leg.end, after: separateEnd })
    await session.act({ ...move, which: 'both' })
    const separateRig = rigIn((await stage.readDraft()).document)
    expect(separateRig.skeleton!.bones).toEqual(bones)
    expect(separateRig.skeleton!.ik.leg_l.end).toEqual(separateEnd)
    const staleTip = { x: movedTip.x - 2, y: movedTip.y - 1 }
    await session.act({ type: 'rigJoint', kind: 'tip', name: 'foot_l', before: movedTip, after: staleTip })
    const shoeShape = separateRig.shapes.find(({ partId }) => partId === foot.id)!
    const shoe = decodePng(await asset.blobs.get(shoeShape.image))
    const solid = Math.floor(shoe.data.findIndex((value, index) => index % 4 === 3 && value > 0) / 4)
    const x = solid % shoe.width
    const y = Math.floor(solid / shoe.width)
    const before = pixelAt(shoe, x, y)
    const color = edited.palette.find((value) => value !== before)!
    await session.act({ type: 'rigPaint', shapeId: shoeShape.id, cells: [{ x, y, before, after: color }] })
    const splitPivot = { x: after.x + 2, y: after.y }
    await session.act({ type: 'rigPoint', partId: foot.id, which: 'pivot', before: after, after: splitPivot })
    const beforeRepair = (await stage.readDraft()).document
    expect(rigIn(beforeRepair).parts.find(({ id }) => id === foot.id)?.pivot).toEqual(splitPivot)
    expect(rigIn(beforeRepair).skeleton!.bones).toEqual(bones)
    expect(rigIn(beforeRepair).shapes).not.toEqual(separateRig.shapes)
    await session.act({ type: 'rigRepairEnd', partId: foot.id })
    const repaired = rigIn((await stage.readDraft()).document)
    expect(repaired).toEqual({
      ...rigIn(beforeRepair),
      skeleton: { ...separateRig.skeleton!, ik, tips }
    })
    await session.undo()
    expect((await stage.readDraft()).document).toEqual(beforeRepair)
    await session.undo()
    await session.undo()
    await session.undo()
    await session.undo()
    await session.undo()
    await session.act({ ...move, which: 'both' })

    const reopened = await EditorSession.open(root, assetId, stage.stageId)
    const reopenedView = await reopened.view()
    expect(reopenedView.docHash).toBe(documentHash(edited))
    expect(reopenedView.rig?.parts.find(({ id }) => id === foot.id)).toMatchObject({ anchor: after, pivot: after })
    expect(reopenedView.rig?.joints.find(({ kind, name }) => kind === 'pivot' && name === foot.joint)).toMatchObject(after)
    expect(reopenedView.rig?.joints.find(({ kind, name }) => kind === 'end' && name === 'leg_l')).toMatchObject(after)

    expect(reopenedView.rig?.joints.find(({ kind, name }) => kind === 'tip' && name === 'foot_l')).toMatchObject(movedTip)

    const check = await prepareStageRun({
      target: target(stage.stageId), worker: prepared.worker, task: { kind: 'check', question: '옮긴 관절 다시 검사' }, seenDraftHash: reopenedView.docHash
    }, { pythonPath })
    const checkDir = await mkdtemp(join(root, 'recheck-'))
    const checked = await runPixelStage(check, checkDir)
    const checkInput: RigFolderJson = JSON.parse(await readFile(join(checkDir, 'rig.json'), 'utf8'))
    expect(checkInput.bones.find(({ name }) => name === foot.joint)?.pivot).toEqual([after.x, after.y])
    expect(checkInput.ik.leg_l.end).toEqual([after.x, after.y])
    expect(checkInput.tips.foot_l).toEqual([movedTip.x, movedTip.y])
    const flex = checked.checks.find(({ id }) => id === 'flex')
    expect(flex?.picture).toBeTruthy()
    expect(flex?.picture).not.toBe(view.checks!.checks.find(({ id }) => id === 'flex')?.picture)
    expect(checked.document).toEqual(edited)
    await confirmStage(target(stage.stageId), documentHash(edited))
  }, 600_000)

  it('모형 동작은 방향마다 리그 동작이 되고, 내보내기에 of와 dir이 붙는다', async () => {
    const motionId = await startMotion(await openLibrary(root), 'humanoid-stand')
    let doc = await openLibraryDoc(await openLibrary(root), 'motion', motionId)
    doc = await actLibraryDoc(await openLibrary(root), 'motion', motionId, { type: 'edit', hash: doc.hash, reason: '시험', document: walk(doc.document as MotionDoc) })
    await actLibraryDoc(await openLibrary(root), 'motion', motionId, { type: 'confirm', hash: doc.hash })
    await createModelMotion({ root, assetId }, { motionId, name: '걷기' }, options)
    const asset = await openAsset(await openLibrary(root), assetId)
    const motions = await findMotions(asset)
    expect(motions.map(({ settings }) => [settings.request.name, settings.dir ?? null, settings.of ?? null, settings.source.stageId]).sort()).toEqual([
      ['걷기', null, null, '06-parts'], ['걷기-ne', 'ne', '걷기', '08-parts-ne']
    ])
    // Each motion's model is the one turned to its direction.
    const turned = motions.find(({ settings }) => settings.dir === 'ne')!
    expect(turned.settings.model!.mannequin.stageId).toBe(MANNEQUIN_STAGE)
    for (const { stage } of motions) {
      const settings = await readMotion(stage)
      const setup = (await readPinned(asset, settings.source)).document
      const document = pixelDocument(setup.width, setup.height, setup.palette)
      document.frames = settings.plan.rows.map(({ durationMs }, i) => ({ id: settings.model!.cutIds[i], durationMs }))
      document.layers = [{ ...structuredClone(rigIn(setup)), frames: {}, poses: {} }]
      document.ramps = setup.ramps
      const dir = await mkdtemp(join(tmpdir(), 'aixel-m10f-build-'))
      const built = await buildRigMotion({ asset, setup, document, plan: settings.plan as never, cuts: document.frames.map((f) => f.id), notices: MODEL_MOTION_NOTICES }, dir, options, null)
      await stage.replaceDraft(built.document, 'human', { inputs: [settings.source, settings.model!.mannequin], startedFrom: settings.source }, null)
      await stage.commitVersion('human')
    }
    expect(await exportStageOf(asset)).toBe('06-parts')
    const written = await writeExportBundle(await openLibrary(root), assetId, options)
    const assetJson = JSON.parse(await readFile(join(written.dir, 'asset.json'), 'utf8'))
    expect(assetJson.directions).toEqual({ set: 'quarter', base: 'se', drawn: ['se', 'ne'], flip: { sw: 'se', nw: 'ne' }, groundY: { se: expect.any(Number), ne: expect.any(Number) } })
    expect(assetJson.motions['걷기-ne']).toMatchObject({ of: '걷기', dir: 'ne', frameCount: 2, durations: [130, 140], loop: true })
    for (const name of ['걷기', '걷기-ne']) {
      expect(assetJson.motions[name].partRig.frames).toHaveLength(2)
      expect(assetJson.motions[name].hand.frames).toHaveLength(2)
    }
    expect(assetJson.motions['걷기']).not.toHaveProperty('of')
    expect(written.exportJson.motions['걷기-ne'].cutIds).toEqual(['c1', 'c2'])
    expect(Object.keys(written.exportJson.files)).toEqual(expect.arrayContaining(['걷기.png', '걷기-ne.png', '기준그림-ne.png']))
    expect(written.olderSourceMotions).toEqual([])
    // M10f fix: the height angle of the confirmed 모형 is kept for the game.
    expect(await readCharacterElevation(await openLibrary(root), 'q')).toBe(30)
  }, 600_000)

  /** Commits `doc` as the next version of `stageId`, on `inputs` (the draft is replaced first). */
  async function commit(stageId: string, doc: PixelDocument, inputs: InputRef[]): Promise<void> {
    const asset = await openAsset(await openLibrary(root), assetId)
    const store = new StageStore<PixelDocument>(asset, stageId)
    await store.replaceDraft(doc, 'human', { inputs, startedFrom: null }, await store.hasDraft() ? await store.readDraft() : null)
    await store.commitVersion('human')
  }

  async function directionsDoc(drawn: Direction[]): Promise<PixelDocument> {
    const asset = await openAsset(await openLibrary(root), assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    const fit = quarterFit()
    const doc = pixelDocument(64, 64, parts.document.palette)
    doc.frames = drawn.map((d) => ({ id: `dir-${d}`, durationMs: 100 }))
    doc.layers = [{ id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림', cels: Object.fromEntries(await Promise.all(drawn.map(async (d) =>
      [`dir-${d}`, { image: await asset.blobs.put(encodePng(guideImage(fitFacing(fit, 'se', d), fit.rest, 64, 64, { joints: false })), 'png'), x: 0, y: 0, z: 0 }]))) }]
    doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: Object.fromEntries(drawn.map((d) => [d, `dir-${d}`])), flip: {} })
    return doc
  }

  it('06의 레이어 이름만 바꾼 새 판으로 보내도 방향 그림, 뒤집기, 방향 동작이 함께 간다', async () => {
    const asset = await openAsset(await openLibrary(root), assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    const doc = structuredClone(parts.document)
    rigIn(doc).name = '이름만 바꾼 부위'
    await commit('06-parts', doc, parts.inputs)
    expect((await openStage(target('06-parts'))).sendWhy).toBeNull()
    // W65 리뷰 1: 부위 is 2판 and the ne 부위 1판; the ne motion screen sends 부위 2판, the stage the bundle goes out from.
    const ne = (await findMotions(await openAsset(await openLibrary(root), assetId))).find(({ settings }) => settings.dir === 'ne')!
    const view = await openMotion({ root, assetId, stageId: ne.stage.stageId })
    expect([view.latestSourceVersion, view.sendVersion]).toEqual([1, 2])
    await expect(sendToGame(await openLibrary(root), assetId, view.latestSourceVersion, options)).rejects.toThrow('2판이 확정됐습니다')
    expect(await sendToGame(await openLibrary(root), assetId, view.sendVersion!, options)).toMatchObject({ version: 2 })
    // 리뷰 4: the last bundle is read part by part, the direction's motion with its own 판.
    expect((await assetGameState(await openLibrary(root), assetId)).exported).toMatchObject({
      parts: [{ label: '기준 그림', version: 2 }, { label: '걷기', version: 1 }, { label: `걷기 · ${DIRECTION_WORDS.ne}`, version: 1 }], newer: []
    })
    const written = { dir: join(root, 'exports', assetId) }
    const assetJson = JSON.parse(await readFile(join(written.dir, 'asset.json'), 'utf8'))
    expect(assetJson.directions).toEqual({ set: 'quarter', base: 'se', drawn: ['se', 'ne'], flip: { sw: 'se', nw: 'ne' }, groundY: { se: expect.any(Number), ne: expect.any(Number) } })
    expect(assetJson.motions['걷기-ne']).toMatchObject({ of: '걷기', dir: 'ne' })
  }, 600_000)

  it('06에서 완전히 가려진 부위의 색도 08이 공유색으로 본다', async () => {
    const asset = await openAsset(await openLibrary(root), assetId)
    const stage = new StageStore<PixelDocument>(asset, '06-parts')
    const basis = (await stage.latestVersion())!
    const doc = structuredClone(basis.document)
    const layer = rigIn(doc)
    const [back, front] = layer.parts.filter(({ role }) => role !== 'fx')
      .filter((part, i, parts) => parts.findIndex(({ id }) => pairedPart(id) === pairedPart(part.id)) === i)
    doc.palette.push('#aa0000', '#00aa00')
    const red = blankImage(1, 1)
    setPixel(red, 0, 0, '#aa0000')
    const frontArt = blankImage(2, 1)
    setPixel(frontArt, 0, 0, '#aa0000')
    setPixel(frontArt, 1, 0, '#00aa00')
    const placements = layer.frames[doc.frames[0].id]
    for (const [part, image] of [[back, red], [front, frontArt]] as const) {
      const placement = placements.find(({ partId }) => partId === part.id)!
      const shape = layer.shapes.find(({ id }) => id === placement.shapeId)!
      shape.image = await asset.blobs.put(encodePng(image), 'png')
      Object.assign(placement, { x: 8, y: 8, swap: {} })
    }
    layer.frames[doc.frames[0].id] = placements.filter(({ partId }) => [back.id, front.id].includes(partId))
    const fixture = new StageStore<PixelDocument>(asset, '06-colour-fixture')
    await fixture.createDraft(doc, 'human', { inputs: basis.inputs, startedFrom: null })
    const version = await fixture.commitVersion('human')
    expect(await basisColorOwners(asset, versionRef(asset, version))).toEqual(new Map([['#00aa00', pairedPart(front.id)]]))
  })

  it('06 그림이 바뀌면 07을 다시 확정할 때까지 보내기를 막고 07에서 그린 방향을 말한다', async () => {
    const asset = await openAsset(await openLibrary(root), assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    const doc = structuredClone(parts.document)
    const dot = blankImage(64, 64)
    setPixel(dot, 1, 1, doc.palette[0])
    doc.layers.push({ id: 'dot', kind: 'pixel', visible: true, name: '점', cels: { [doc.frames[0].id]: { image: await asset.blobs.put(encodePng(dot), 'png'), x: 0, y: 0, z: 0 } } })
    await commit('06-parts', doc, parts.inputs)
    const why = (await openStage(target('06-parts'))).sendWhy
    expect(why).toMatch(/방향 단계에서 그린 방향\(ne\)/)
    await expect(writeExportBundle(await openLibrary(root), assetId, options)).rejects.toThrow(/방향 단계에서 그린 방향\(ne\)/)
  }, 600_000)

  it('08은 다른 방향만 바뀐 07에는 막히지 않고, 제 방향이 빠지면 그렇다고 말한다', async () => {
    const asset = await openAsset(await openLibrary(root), assetId)
    const parts = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    await commit(DIRECTIONS_STAGE, await directionsDoc(['ne', 'nw']), [versionRef(asset, parts)])
    let view = await openStage(target('08-parts-ne'))
    expect(view.upstream).toEqual([])
    expect(view.redoWhy).toBeNull()
    const written = await writeExportBundle(await openLibrary(root), assetId, options)
    expect(JSON.parse(await readFile(join(written.dir, 'asset.json'), 'utf8')).directions.drawn).toEqual(['se', 'ne', 'nw'])

    await commit(DIRECTIONS_STAGE, await directionsDoc(['nw']), [versionRef(asset, parts)])
    view = await openStage(target('08-parts-ne'))
    expect(view.upstream).toMatchObject([{ stageId: DIRECTIONS_STAGE, note: '새 방향 그림 판에는 ne 방향 그림이 없습니다' }])
    expect(view.redoWhy).toBe('바뀐 앞 판을 어떻게 쓸지 골라 주세요.')
    // The 07 that goes to the game no longer draws ne: 걷기-ne stays out, and the game turns 걷기 for ne.
    const again = JSON.parse(await readFile(join((await writeExportBundle(await openLibrary(root), assetId, options)).dir, 'asset.json'), 'utf8'))
    expect(again.directions.drawn).toEqual(['se', 'nw'])
    expect(again.motions).not.toHaveProperty('걷기-ne')
  }, 600_000)

  it('축소한 07의 배치로 08 리그, 모형 동작과 보내기 발 줄을 만든다', async () => {
    const lib = await openLibrary(root)
    const asset = await openAsset(lib, assetId)
    const base = (await new StageStore<PixelDocument>(asset, '06-parts').latestVersion())!
    const fit = quarterFit()
    const placement = directionPlacements(fit, 'se', ['ne'], filled(1, 28)).ne!
    expect(placement.fit!.scale).toBeLessThan(fit.scale)
    const doc = await directionsDoc(['ne'])
    doc.directions!.placements = { ne: placement }
    const art = guideImage(placement.fit!, fit.rest, 64, 64, { joints: false })
    const paint = doc.layers[0]
    if (paint.kind !== 'pixel') throw new Error('방향 그림 레이어 없음')
    paint.cels['dir-ne'].image = await asset.blobs.put(encodePng(art), 'png')
    const directions = new StageStore<PixelDocument>(asset, DIRECTIONS_STAGE)
    await directions.replaceDraft(doc, 'human', { inputs: [versionRef(asset, base)], startedFrom: null }, await directions.readDraft())
    await confirmStage(target(DIRECTIONS_STAGE), (await openStage(target(DIRECTIONS_STAGE))).draft!.documentHash)
    const confirmed = (await directions.latestVersion())!

    const parts = new StageStore<PixelDocument>(asset, '08-parts-ne')
    const oldParts = await parts.latestVersion()
    if (oldParts && await parts.hasDraft()) {
      await parts.replaceDraft(oldParts.document, 'human', { inputs: [versionRef(asset, confirmed)], startedFrom: null }, await parts.readDraft())
    }
    const view = await openStage(target(parts.stageId))
    const run = await prepareStageRun({
      target: target(parts.stageId), worker: { type: 'app', job: 'script', name: '부위' },
      task: { kind: 'stage' }, seenDraftHash: view.draft?.documentHash ?? null
    }, options)
    expect(run.draft?.origin).toBeTruthy()
    const stale = { ...run, draft: structuredClone(run.draft!) }
    stale.draft.origin!.inputs[0].hash = oldParts!.inputs[0].hash
    expect(stale.draft.origin!.inputs[0].hash).not.toBe(run.inputs[0].hash)
    const recut = await runDirectionParts(stale, join(root, 'scaled-parts'), options)
    expect(rigIn(recut.document).directionSetup).toMatchObject({ seamCells: expect.any(Number), review: expect.any(Array) })
    expect(recut.checks.some(({ id }) => id === 'direction-seams')).toBe(true)

    await acceptPixelStage(run, await runPixelStage(run, join(root, 'scaled-parts')), 'r-scaled-parts')
    await confirmStage(target(parts.stageId), (await openStage(target(parts.stageId))).draft!.documentHash)
    const setup = (await parts.latestVersion())!
    expect(rigIn(setup.document).skeleton!.groundY).toBe(28)
    const session = await poseContext(await openAsset(lib, assetId))
    expect(session.directions.find(({ dir }) => dir === 'ne')).toMatchObject({ fit: placement.fit, ready: true })

    const motionId = await startMotion(lib, 'humanoid-stand')
    const draft = await openLibraryDoc(lib, 'motion', motionId)
    const motion = walk(draft.document as MotionDoc)
    const edited = await actLibraryDoc(lib, 'motion', motionId, { type: 'edit', hash: draft.hash, reason: '시험', document: motion })
    await actLibraryDoc(lib, 'motion', motionId, { type: 'confirm', hash: edited.hash })
    await createModelMotion({ root, assetId }, { motionId, name: '축소 배치 걷기' }, options)
    const made = (await findMotions(await openAsset(lib, assetId))).find(({ settings }) => settings.request.name === '축소 배치 걷기-ne')!
    expect(made.settings.source).toEqual(versionRef(asset, setup))
    const expected = await planFromModel(asset, setup.document, motionFit(placement.fit!, asset.meta.initialPose), motion, options)
    const unscaled = await planFromModel(asset, setup.document, motionFit(fitFacing(fit, 'se', 'ne'), asset.meta.initialPose), motion, options)
    expect(made.settings.plan).toEqual(expected.plan)
    expect(made.settings.plan).not.toEqual(unscaled.plan)

    const written = await writeExportBundle(lib, assetId, options)
    const exported = JSON.parse(await readFile(join(written.dir, 'asset.json'), 'utf8'))
    expect(exported.directions.groundY.ne).toBe(rigIn(setup.document).skeleton!.groundY)
  }, 60_000)
})

describe('방향 세트의 모형과 뒤집기 알림 (M10f 고침)', () => {
  let root: string
  afterAll(async () => {
    if (root) await rm(root, { recursive: true, force: true })
  })

  it('게임에 고른 높이각이 다음 모형의 기본이 되고, 모형을 확정하기 전에는 07을 시작하지 않는다', async () => {
    registerBuiltinMethods()
    root = await mkdtemp(join(tmpdir(), 'aixel-m10f-fix-'))
    const lib = await createLibrary(root)
    await import('../../src/core/fsx').then(({ writeJsonAtomic }) => writeJsonAtomic(join(root, 'profiles', 'q.json'), {
      schemaVersion: 1, gameId: 'q', version: 1, view: 'top', camera: 'quarter', referenceHeight: 48, tileSize: null,
      palette: null, style: null, characters: [], items: []
    }))
    expect(await readCharacterElevation(lib, 'q')).toBeNull()
    await saveCharacterElevation(lib, 'q', 40)
    const { asset } = await createCharacter(root, { name: '두 번째', request: '사람', gameId: 'q', partRig: 'biped', mannequin: true, directionSet: 'quarter' })
    const target = (stageId: string) => ({ root, assetId: asset.meta.assetId, stageId })
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(box()), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    await openStage(target(MANNEQUIN_STAGE))
    const model = mannequinLayer((await new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE).readDraft()).document)!
    expect(model.layer.mannequin.view).toEqual({ azimuth: 315, elevation: 40 })

    // An older 06 (made before the 모형) does not open 07.
    const parts = new StageStore<PixelDocument>(asset, '06-parts')
    await parts.createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(box()), 'png')), 'human', { inputs: [], startedFrom: null })
    await parts.commitVersion('human')
    const why = '모형 단계를 확정하면 방향 그림을 그릴 수 있습니다.'
    expect((await openStage(target(DIRECTIONS_STAGE))).redoWhy).toBe(why)
    await expect(prepareStageRun({ target: target(DIRECTIONS_STAGE), worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, task: { kind: 'stage' }, seenDraftHash: null }, { pythonPath }))
      .rejects.toThrow(why)

    // Confirming the 모형 keeps its angle for the game.
    await saveCharacterElevation(lib, 'q', 10)
    await confirmStage(target(MANNEQUIN_STAGE), (await openStage(target(MANNEQUIN_STAGE))).draft!.documentHash)
    expect(await readCharacterElevation(lib, 'q')).toBe(40)
  })

  it('옆으로 보는 캐릭터의 모형은 위에서 보는 게임의 높이각을 받지 않고, 그렇게 맞춘 모형도 동작에서 제 키로 선다 (W166)', async () => {
    const lib = await openLibrary(root)
    await saveCharacterElevation(lib, 'q', 50)
    const { asset } = await createCharacter(root, { name: '옆 캐릭터', request: '사람', gameId: 'q', partRig: 'biped', mannequin: true })
    asset.meta.viewpoint = 'side'
    await saveAssetMeta(asset)
    const target = { root, assetId: asset.meta.assetId, stageId: MANNEQUIN_STAGE }
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(box()), 'png')), 'human', { inputs: [], startedFrom: null })
    await touch.commitVersion('human')
    await openStage(target)
    const stage = new StageStore<PixelDocument>(asset, MANNEQUIN_STAGE)
    const draft = await stage.readDraft(), document = structuredClone(draft.document), { layer } = mannequinLayer(document)!
    expect(layer.mannequin.view).toEqual({ azimuth: 270, elevation: 0 })

    // One fitted before W166, as if seen from above, to the same height on the picture.
    const tall = (fit: MannequinFit) => { const { top, bottom } = screenBounds(fit, posedModel(fit)); return bottom - top }
    const steep = { ...layer.mannequin, view: { azimuth: 270, elevation: 50 } }
    steep.scale *= tall(layer.mannequin) / tall(steep)
    layer.mannequin = steep
    await stage.replaceDraft(document, 'human', draft.origin!, draft)
    await stage.commitVersion('human')
    const { fit } = await poseContext(asset)
    expect(fit.view.elevation).toBe(0)
    expect(tall(fit)).toBeCloseTo(tall(steep), 3)
  })

  it('뒤집는 방향이 있으면 든 물건을 찾지 못해도 쓰는 손이 바뀐다고 알린다', async () => {
    const doc = pixelDocument(8, 8, [])
    doc.directions = withFlips({ set: 'quarter', base: 'se', drawn: {}, flip: {} })
    const check = await flipNotice(undefined as never, doc, [])
    expect(check).toMatchObject({ level: 'notice', amount: '뒤집기 1개' })
    expect(check!.text).toContain('든 물건과 쓰는 손이 반대 손으로 갑니다')
  })
})
