import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { KeyRing, type KeyPermission } from '../../src/core/ai/keys'
import { callTool, type ToolContext } from '../../src/core/ai/tools'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import type { RigFolderJson } from '../../src/core/methods/pixel/rigFolder'
import { readRigFolder } from '../../src/core/methods/pixel/rigFolderIo'
import { duplicateFrame } from '../../src/core/methods/pixel/frameChanges'
import { moveCells, reorderParts, resetFrameOrder, setPartOrder, setPartPoint } from '../../src/core/methods/pixel/rigChanges'
import { rigScope, scopeProblem } from '../../src/core/methods/pixel/rigScope'
import { rigDrawOrder } from '../../src/core/methods/pixel/render'
import { createAiDraft, openAiDraft, takeRun } from '../../src/core/aiDraft'
import type { EditChange } from '../../src/core/edits'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { EditorSession, type RigTurner } from '../../src/main/editorService'
import { stageContext } from '../../src/core/stages/character'
import { listCharacterTodos } from '../../src/core/stages/characterTodos'
import { countPartEdits } from '../../src/core/stages/partEdits'
import { inspectDrawnCuts, type RigMotionBuild } from '../../src/core/stages/rigMotion'
import { confirmMotion, createMotion, openMotion, readMotion, readRigMotionChecks, recordMotionReview, recordRigMotionChecks, settingsPath } from '../../src/core/stages/motions'
import { writeJsonAtomic } from '../../src/core/fsx'
import { openStage, saveStageArtifacts, setOutline } from '../../src/core/stages/state'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const LIGHT = '#f0c09a'

/** A 6×6 two-part rig: body (back) and an arm (front) over the body's cells (2, 2) and (2, 3). */
function rigJson(): RigFolderJson {
  return {
    version: 1,
    char: 'test',
    body: 'biped',
    canvas: [6, 6],
    ground_y: 5,
    height: 6,
    bones: [
      { name: 'root', parent: null, pivot: [2, 4], radius: 2, part: 'torso' },
      { name: 'neck', parent: 'root', pivot: [2, 1], radius: 1, part: 'torso' },
      { name: 'arm_near_up', parent: 'neck', pivot: [2, 2], radius: 1, part: 'arm_near_up' }
    ],
    ik: {},
    slots: [
      { name: 'torso', bone: 'root', part: 'torso', bones: ['root', 'neck'] },
      { name: 'arm_near_up', bone: 'arm_near_up', part: 'arm_near_up', bones: ['arm_near_up'] }
    ],
    tips: { neck: [2, 0] },
    rest: null,
    thickness: { arm_near_up: 1 },
    edits: [],
    symbols: { '.': null, '1': DARK, '2': RED, '3': LIGHT },
    base: 'base.png'
  }
}

const PARTS = {
  torso: { at: [1, 0] as [number, number], rows: ['22', '11', '11', '11', '11', '1.'] },
  arm_near_up: { at: [2, 2] as [number, number], rows: ['3', '3'] }
}

/** An asset whose `stageId` draft holds only the rig layer; `partRig` goes into meta.json when given. */
async function rigAsset(stageId: string, partRig: string | null, rig = rigJson()) {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED, LIGHT] })
  if (partRig) {
    const path = join(lib.root, 'assets', assetId, 'meta.json')
    await writeFile(path, JSON.stringify({ ...JSON.parse(await readFile(path, 'utf8')), partRig }))
  }
  const asset = await openAsset(lib, assetId)
  const { layer } = await readRigFolder({ rig, parts: PARTS }, { blobs: asset.blobs }, { layerId: 'rig', frameId: 'f1' })
  const doc: PixelDocument = { schemaVersion: PIXEL_SCHEMA_VERSION, width: 6, height: 6, palette: [DARK, RED, LIGHT], frames: [{ id: 'f1', durationMs: 100 }], tags: [], layers: [layer] }
  const stage = new StageStore<PixelDocument>(asset, stageId)
  await stage.createDraft(doc, 'tool:test')
  return { lib, assetId, stage }
}

it.skipIf(!process.env.AIXEL_TEST_PYTHON)('그린 컷 검사에서 숨긴 자세를 비교하고 검사 통과와 관계없이 알림을 돌려준다', async () => {
  const { stage } = await rigAsset('06-parts', 'biped')
  const { asset } = stage
  const { document: setup } = await stage.readDraft()
  const document = structuredClone(setup)
  document.layers[0].visible = false
  const picture = blankImage(6, 6)
  setPixel(picture, 5, 0, LIGHT)
  const cel = { image: await asset.blobs.put(encodePng(picture), 'png'), x: 0, y: 0, z: 0 }
  const drawn: PixelDocument = { ...document, layers: [...document.layers,
    { id: 'drawn', name: '그린 컷', kind: 'pixel', visible: true, cels: { f1: cel } },
    { id: 'other', name: '다른 그림', kind: 'pixel', visible: true, cels: { f1: { ...cel, y: 1 } } }
  ] }
  const pose = { rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} }
  const input: RigMotionBuild = { asset, setup, document, cuts: ['f1'], plan: {
    kind: 'rig', rows: [{ pose: '정지', durationMs: 100, x: 0, y: 0 }],
    rig: { poses: [pose], cuts: [{}], loop: false, ground: 'floor', travel: 0, hit: null }
  } }
  const resourceRoot = await tempDir()
  await mkdir(join(resourceRoot, 'python'))
  await writeFile(join(resourceRoot, 'python', 'rig.py'), [
    'import json, sys',
    'from pathlib import Path',
    'root = Path(sys.argv[2])',
    'request = json.loads((root / "in.json").read_text())',
    'check = (root / "fixture.json").read_text()',
    'out = root / "out"',
    'out.mkdir()',
    '(out / "check.json").write_text(check)',
    '(out / "result.json").write_text(json.dumps({"ok": True, "sourceHash": request["sourceHash"], "error": None, "files": ["check.json"]}))'
  ].join('\n'))
  const options = { resourceRoot, pythonPath: process.env.AIXEL_TEST_PYTHON }
  const warning = { frame: 1, rule: 'clean', check: 'drawn', text: '몸 안쪽 외곽선' }
  const clean = { frameId: 'f1', rule: 'clean', check: 'drawn', text: warning.text, notice: true }
  const passing = await tempDir()
  await writeJsonAtomic(join(passing, 'fixture.json'), { pass: true, failures: [], warningDetails: [warning] })
  expect(await inspectDrawnCuts(input, passing, options, drawn)).toEqual({ failures: [clean], skipped: [] })
  const request = JSON.parse(await readFile(join(passing, 'in.json'), 'utf8'))
  expect(request.args).toMatchObject({ profile: 'generated', frames: ['drawn-1.png'], poseFrames: ['pose-1.png'] })
  const guide = decodePng(await readFile(join(passing, 'pose-1.png')))
  const paint = decodePng(await readFile(join(passing, 'drawn-1.png')))
  expect(pixelAt(guide, 2, 2)).toBe(LIGHT)
  expect(pixelAt(guide, 5, 0)).toBeNull()
  expect(pixelAt(paint, 5, 0)).toBe(LIGHT)
  expect(pixelAt(paint, 2, 2)).toBeNull()
  expect(pixelAt(paint, 5, 1)).toBeNull()
  expect(document.layers[0].visible).toBe(false)

  const failing = await tempDir()
  await writeJsonAtomic(join(failing, 'fixture.json'), { pass: false, warningDetails: [warning], failures: [
    { frame: 1, check: 'plan', rule: 'ground', text: '계획 바닥' },
    { frame: 1, check: 'drawn', rule: 'ground', text: '그림 바닥' }
  ] })
  expect((await inspectDrawnCuts(input, failing, options, drawn)).failures).toEqual([
    { frameId: 'f1', check: 'plan', rule: 'ground', text: '계획 바닥', notice: true },
    { frameId: 'f1', check: 'drawn', rule: 'ground', text: '그림 바닥' },
    clean
  ])
})

async function toolSetup(stageId: string, permission: KeyPermission = 'edit', scope: { parts?: string[] } = {}) {
  const { lib, assetId, stage } = await rigAsset(stageId, 'biped')
  const keys = new KeyRing()
  const key = keys.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId, permission, ...scope })
  const ctx: ToolContext = { key, isLive: () => keys.isLive(key.token) }
  return { stage, ctx }
}

const hashOf = async (stage: StageStore<PixelDocument>): Promise<string> => documentHash((await stage.readDraft()).document)
const rigLayer = async (stage: StageStore<PixelDocument>) => {
  const layer = (await stage.readDraft()).document.layers[0]
  if (layer.kind !== 'rig-part') throw new Error('no rig layer')
  return layer
}

describe('rig AI tools', () => {
  it('reads the part tree and moves a part forward, refusing a stale base', async () => {
    const { stage, ctx } = await toolSetup('06-parts')
    const read = await callTool(ctx, 'rig_read', {})
    expect(read.text).toContain('torso "몸통"')
    expect(read.text).toContain('arm_near_up "가까운 위팔" 부모 torso')
    const base = await hashOf(stage)
    const out = await callTool(ctx, 'rig_set_part', { baseHash: base, reason: '팔을 몸 뒤로', partId: 'arm_near_up', order: { before: 1, after: 0 } })
    expect(out.text).toContain('고쳤습니다')
    expect((await rigLayer(stage)).parts.map((p) => p.id)).toEqual(['arm_near_up', 'torso'])
    await expect(callTool(ctx, 'rig_set_part', { baseHash: base, reason: '다시', partId: 'torso', order: { before: 1, after: 0 } })).rejects.toThrow()
  })

  it('keeps tools to their stage and the key to its parts', async () => {
    const { stage, ctx } = await toolSetup('06-parts', 'edit', { parts: ['torso'] })
    const base = await hashOf(stage)
    await expect(callTool(ctx, 'rig_set_joints', { baseHash: base, reason: '관절', pivots: { neck: { before: { x: 2, y: 1 }, after: { x: 2, y: 2 } } } })).rejects.toThrow(/관절에서만/)
    await expect(callTool(ctx, 'rig_set_part', { baseHash: base, reason: '팔 앵커', partId: 'arm_near_up', anchor: { before: { x: 2, y: 2 }, after: { x: 3, y: 2 } } })).rejects.toThrow()
    expect(await hashOf(stage)).toBe(base)
  })

  it('paints only hidden cells of a 06 shape', async () => {
    const { stage, ctx } = await toolSetup('06-parts')
    const base = await hashOf(stage)
    // torso.base cell (1, 2) is canvas (2, 2), under the arm; (0, 2) is canvas (1, 2), in plain sight.
    await expect(callTool(ctx, 'rig_shape_cells', { baseHash: base, reason: '보이는 칸', shapeId: 'torso.base', cells: [{ x: 0, y: 2, before: DARK, after: RED }] })).rejects.toThrow(/보이는 칸/)
    const out = await callTool(ctx, 'rig_shape_cells', { baseHash: base, reason: '가려진 칸', shapeId: 'torso.base', cells: [{ x: 1, y: 2, before: DARK, after: RED }] })
    expect(out.text).toContain('고쳤습니다')
  })

  it('reports ownership, hidden paint and attachment edits with the same composite', async () => {
    const { lib, assetId, stage } = await rigAsset('06-parts', 'biped')
    const keys = new KeyRing()
    const key = keys.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId: stage.stageId, permission: 'edit' })
    await callTool({ key, isLive: () => keys.isLive(key.token) }, 'rig_shape_cells', {
      baseHash: await hashOf(stage), reason: '가려진 칸', shapeId: 'torso.base', cells: [{ x: 1, y: 2, before: DARK, after: RED }]
    })
    const { document: doc } = await stage.readDraft()
    const rig = await rigLayer(stage)
    const moves = await moveCells(doc, { blobs: stage.asset.blobs }, rig.id, 'f1', 'torso', [{ x: 2, y: 3, from: 'arm_near_up' }])
    await stage.saveEdit({ author: 'human', baseHash: documentHash(doc), changes: moves })
    const edited = (await stage.readDraft()).document
    const before = rig.parts[0].anchor
    await stage.saveEdit({ author: 'human', baseHash: documentHash(edited), changes: setPartPoint(edited, rig.id, 'torso', 'anchor', {
      before, after: { x: before.x + 1, y: before.y }
    }) })

    const opened = await openStage({ root: lib.root, assetId, stageId: '06-parts' })
    expect(opened.partEdits?.draft).toEqual({ moved: 1, hidden: 1, points: 1 })

    await stage.commitVersion('human')
    const target = { root: lib.root, assetId, stageId: '06-parts' }
    const confirmed = await openStage(target)
    expect(confirmed.draft?.startedFrom?.version).toBe(1)
    expect(confirmed.partEdits?.draft).toEqual({ moved: 0, hidden: 0, points: 0 })

    const afterConfirm = (await stage.readDraft()).document
    const nextMove = await moveCells(afterConfirm, { blobs: stage.asset.blobs }, rig.id, 'f1', 'torso', [{ x: 2, y: 2, from: 'arm_near_up' }])
    await stage.saveEdit({ author: 'human', baseHash: documentHash(afterConfirm), changes: nextMove })
    expect((await openStage(target)).partEdits?.draft).toEqual({ moved: 1, hidden: 0, points: 0 })
  })

  it('ignores front-to-back order at an overlapping cell with a recorded move', async () => {
    const { stage } = await rigAsset('06-parts', 'biped')
    const draft = (await stage.readDraft()).document
    const rig = await rigLayer(stage)
    // A legacy rectangular move includes this overlapping cell in its recorded box.
    const withMove = { ...rig, moves: [{ part: 'torso', from: 'arm_near_up', box: [2, 2, 2, 3] as [number, number, number, number] }] }
    const before = { ...draft, layers: [withMove] }
    await stage.replaceDraft(before, 'human', { inputs: [], startedFrom: null }, await stage.readDraft())
    await stage.saveEdit({ author: 'human', baseHash: documentHash(before), changes: reorderParts(before, rig.id, 'f1', 'arm_near_up', 0, 'all') })
    const after = (await stage.readDraft()).document
    expect(await countPartEdits(before, after, { blobs: stage.asset.blobs })).toEqual({ moved: 0, hidden: 0, points: 0 })
  })

  it('says rig_pose needs the rig build when the app has not given one', async () => {
    const { stage, ctx } = await toolSetup('motion-walk')
    await expect(callTool(ctx, 'rig_pose', { baseHash: await hashOf(stage), reason: '자세', cuts: [{ frameId: 'f1', before: null, after: { rot: { neck: 10 } } }] })).rejects.toThrow()
  })
})

describe('rig motion checks', () => {
  it('reuses required checks with only the outline findings removed, for the motion and its to-do rows', async () => {
    const { lib, assetId, stage: base } = await rigAsset('06-parts', 'biped')
    const { document } = await base.commitVersion('human')
    const assetTarget = { root: lib.root, assetId }
    const { stageId } = await createMotion(assetTarget, { name: '걷기', description: '한 걸음 걷습니다.', frameCount: 1, loop: false })
    const target = { ...assetTarget, stageId }
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
    const { source } = await readMotion(stage)
    const hash = documentHash(document)
    await stage.createDraft(document, 'tool:test', { inputs: [source], startedFrom: source })
    await recordMotionReview(stage, hash, source, 'claude', '그림을 검토했습니다.', [{ top: 0, bottom: 5, areaPercent: 100 }])
    const cell = { frameId: 'f1', x: 1, y: 0, partId: 'torso' }
    const placement = { rule: 'placement', text: '몸통이 계획과 어긋납니다.', cell }
    const notice = { rule: 'mass', text: '무게 중심을 봐 주세요.', notice: true }
    const outline = [{ text: '외곽선 지적', rule: 'outline' }, { text: '외곽선 칸 지적', cell }]
    const legacyOutline = '1번: 외곽선 기준 위치(붙은 부위 이음매에 선) 1곳 — 칸(x,y): (1,0)'
    const legacyBlock = '1번 컷: 바뀐 관절이나 부위 배치로 다시 지어 주세요.'
    const saved = [...outline, placement, notice, legacyOutline, legacyBlock]
    const requiredFile = join(stage.dir, 'rig-checks', `v${source.version}-${hash}.json`)
    await recordRigMotionChecks(stage, document, source, [])
    await writeFile(requiredFile, JSON.stringify(saved))
    expect((await openMotion(target)).rigFailures).toHaveLength(saved.length)

    await setOutline(assetTarget, false)
    const optionalStage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
    const optional = await openMotion(target)
    expect(optional.rigFailures).toEqual([placement, notice, { text: legacyBlock }])
    expect(optional.canConfirm).toBe(false)
    expect((await listCharacterTodos(assetTarget)).rows.filter((row) => row.stageId === stageId)
      .map(({ problem, status }) => ({ problem, status }))).toEqual([
      { problem: placement.text, status: 'block' },
      { problem: notice.text, status: 'notice' },
      { problem: legacyBlock, status: 'block' }
    ])
    expect(JSON.parse(await readFile(requiredFile, 'utf8'))).toEqual(saved)
    expect(await readRigMotionChecks(optionalStage, { ...document, frames: [{ ...document.frames[0], durationMs: 200 }] }, source)).toBeUndefined()
    expect(await readRigMotionChecks(optionalStage, document, { ...source, version: 2 })).toBeUndefined()

    await recordRigMotionChecks(stage, document, source, outline)
    expect(await openMotion(target)).toMatchObject({ rigFailures: [], canConfirm: true })
    await recordRigMotionChecks(optionalStage, document, source, [notice])
    expect((await openMotion(target)).rigFailures).toEqual([notice])
    await setOutline(assetTarget, true)
    expect(await openMotion(target)).toMatchObject({ rigFailures: outline, canConfirm: false })
    await setOutline(assetTarget, false)
    expect((await confirmMotion(target, hash)).version).toBe(1)
  })
})

describe('editor rig screen', () => {
  it('shows the pinned part setup beside the points even after a newer setup is confirmed', async () => {
    const { lib, assetId, stage: setup } = await rigAsset('06-parts', 'biped')
    const initial = await setup.commitVersion('human')
    const { stageId } = await createMotion({ root: lib.root, assetId }, { name: '걷기', description: '한 걸음 걷습니다.', frameCount: 1, loop: false })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
    const { source } = await readMotion(stage)
    await stage.createDraft(initial.document, 'tool:test', { inputs: [source], startedFrom: source })
    await edit(setup, (doc) => reorderParts(doc, 'rig', 'f1', 'arm_near_up', 0, 'all'))
    await setup.commitVersion('human')

    const { rig } = await (await EditorSession.open(lib.root, assetId, stageId)).view()
    const reference = rig?.reference
    if (!reference) throw new Error('no reference picture')
    expect([reference.width, reference.height]).toEqual([6, 6])
    const image = decodePng(Buffer.from(reference.png.split(',')[1], 'base64'))
    expect(pixelAt(image, 2, 2)).toBe(LIGHT)
  })

  it('reorders one cut or every cut as one undoable edit', async () => {
    const { lib, assetId, stage } = await rigAsset('06-parts', 'biped')
    const source = (await stage.readDraft()).document
    const second = duplicateFrame(source, 'f1')
    await edit(stage, () => second.changes)
    const session = await EditorSession.open(lib.root, assetId, '06-parts')
    const order = async (cut: string) => {
      const layer = await rigLayer(stage)
      return rigDrawOrder(layer.parts.map((p) => p.id), layer.frames[cut]).map((p) => p.partId)
    }
    const back = ['torso', 'arm_near_up']
    const front = ['arm_near_up', 'torso']
    const before = (await session.view()).history.length
    expect((await session.view()).rig?.parts.find((p) => p.id === 'torso')?.turnBones.map((b) => b.id)).toEqual(['root', 'neck'])
    await session.act({ type: 'rigReorder', frameId: 'f1', partId: 'torso', to: 1, scope: 'frame' })
    expect(await order('f1')).toEqual(front)
    expect(await order(second.frameId)).toEqual(back)
    expect((await session.view()).frames.map((f) => f.rigOrderChanged)).toEqual([true, false])
    expect((await session.view()).history.length).toBe(before + 1)
    await session.undo()
    expect(await order('f1')).toEqual(back)
    await session.act({ type: 'rigReorder', frameId: 'f1', partId: 'torso', to: 1, scope: 'all' })
    expect(await order('f1')).toEqual(front)
    expect(await order(second.frameId)).toEqual(front)
    expect((await session.view()).history.length).toBe(before + 1)
    await session.undo()
    expect(await order('f1')).toEqual(back)
    expect(await order(second.frameId)).toEqual(back)
  })

  it('writes the right pose order for ordinary and reconstructed motion rebuilds', async () => {
    const { stage } = await rigAsset('06-parts', 'biped')
    const doc = (await stage.readDraft()).document
    const layer = doc.layers[0]
    if (layer.kind !== 'rig-part') throw new Error('no rig layer')
    const withPose: PixelDocument = { ...doc, layers: [{ ...layer, poses: { f1: POSE } }] }
    const changed = (reconstructed: boolean) => {
      const change = reorderParts(withPose, 'rig', 'f1', 'torso', 1, 'frame', reconstructed, true)[0]
      if (change.type !== 'value') throw new Error('expected layer change')
      return (change as unknown as { after: typeof layer }).after
    }
    expect(changed(false).poses?.f1.order).toEqual({ torso: 1, arm_near_up: 0 })
    expect(changed(true).poses?.f1.order).toEqual({ torso: 1, arm_near_up: -1 })
    const moved = changed(false)
    const defaultReversed: PixelDocument = { ...doc, layers: [{ ...moved, parts: [...moved.parts].reverse() }] }
    const reset = resetFrameOrder(defaultReversed, 'rig', 'f1')[0]
    if (reset.type !== 'value') throw new Error('expected layer change')
    expect((reset as unknown as { after: typeof layer }).after.poses?.f1.order).toEqual({ arm_near_up: 0, torso: 1 })
  })

  it('moves past the visible target in the default order even when a cut omits parts', async () => {
    const { stage } = await rigAsset('06-parts', 'biped')
    const doc = (await stage.readDraft()).document
    const layer = doc.layers[0]
    if (layer.kind !== 'rig-part') throw new Error('no rig layer')
    const middle = { ...layer.parts[1], id: 'hidden' }
    const sparse: PixelDocument = { ...doc, layers: [{ ...layer, parts: [layer.parts[0], middle, layer.parts[1]] }] }
    const change = reorderParts(sparse, 'rig', 'f1', 'torso', 1, 'all')[0]
    if (change.type !== 'value') throw new Error('expected layer change')
    const moved = (change as unknown as { after: typeof layer }).after
    expect(moved.parts.map((p) => p.id)).toEqual(['hidden', 'arm_near_up', 'torso'])
    expect(rigDrawOrder(moved.parts.map((p) => p.id), moved.frames.f1).map((p) => p.partId)).toEqual(['arm_near_up', 'torso'])
  })

  it('shows the rig only when meta.partRig is set', async () => {
    const off = await rigAsset('06-parts', null)
    expect((await (await EditorSession.open(off.lib.root, off.assetId, '06-parts')).view()).rig).toBeNull()
    const on = await rigAsset('06-parts', 'biped')
    const rig = (await (await EditorSession.open(on.lib.root, on.assetId, '06-parts')).view()).rig
    expect(rig).toMatchObject({ stage: 'parts', partRig: 'biped' })
    expect(rig?.parts.map((p) => [p.name, p.depth, p.parentName])).toEqual([
      ['몸통', 0, null],
      ['가까운 위팔', 1, '몸통']
    ])
    expect(rig?.owners[2 * 6 + 2]).toBe('arm_near_up')
    expect(rig?.owners[2 * 6 + 1]).toBe('torso')
    expect(rig?.rebuildWhy).toBe('자세는 캐릭터 동작 단계에서 짓습니다')
  })

  it('moves an anchor, changes the order and paints a hidden cell, each one undoable edit', async () => {
    const { lib, assetId, stage } = await rigAsset('06-parts', 'biped')
    const session = await EditorSession.open(lib.root, assetId, '06-parts')
    await session.act({ type: 'rigPoint', partId: 'arm_near_up', which: 'anchor', before: { x: 2, y: 2 }, after: { x: 2, y: 3 } })
    await session.act({ type: 'rigOrder', partId: 'arm_near_up', before: 1, after: 0 })
    await expect(session.act({ type: 'rigPaint', shapeId: 'torso.base', cells: [{ x: 0, y: 2, before: DARK, after: RED }] })).rejects.toThrow(/보이는 칸/)
    const view = await session.view()
    expect(view.history.map((h) => h.reason)).toEqual(['가까운 위팔을 뒤로', '가까운 위팔 붙는 점을 (2, 2)에서 (2, 3)로 옮김'])
    expect((await rigLayer(stage)).parts.find((p) => p.id === 'arm_near_up')?.anchor).toEqual({ x: 2, y: 3 })
    await session.undo()
    expect((await rigLayer(stage)).parts.map((p) => p.id)).toEqual(['torso', 'arm_near_up'])
    // With the arm back in front, torso (1, 2) is hidden again and may be painted.
    await session.act({ type: 'rigPaint', shapeId: 'torso.base', cells: [{ x: 1, y: 2, before: DARK, after: RED }] })
    expect((await session.view()).history[0].reason).toBe('몸통 모양 1칸 칠함')
    await session.act({ type: 'rigPaint', shapeId: 'torso.base', cells: [{ x: 1, y: 2, before: RED, after: null }] })
    expect((await session.view()).history[0].reason).toBe('몸통 모양 1칸 지움')
  })

  it('adds a ramp and refuses a pose without the rig build', async () => {
    const { lib, assetId } = await rigAsset('motion-walk', 'biped')
    const session = await EditorSession.open(lib.root, assetId, 'motion-walk')
    await session.act({ type: 'rigRamp', name: '피부', before: null, after: [DARK, LIGHT] })
    expect((await session.view()).rig?.ramps).toEqual([{ name: '피부', colors: [DARK, LIGHT] }])
    expect((await session.view()).rig?.rebuildWhy).toBe('리그 짓기(Python)가 이 창에 아직 연결되지 않았습니다')
    await expect(session.act({ type: 'rigPose', frameId: 'f1', rot: { neck: 10 } })).rejects.toThrow('리그 짓기(Python)가 이 창에 아직 연결되지 않았습니다')
  })

  it('turns the chosen part −15°, 0° and +15° through the app turner, and says why when there is none', async () => {
    const { lib, assetId } = await rigAsset('06-parts', 'biped')
    const session = await EditorSession.open(lib.root, assetId, '06-parts')
    expect((await session.view()).rig?.turnWhy).toBe('돌려 보기(Python)가 이 창에 아직 연결되지 않았습니다')
    await expect(session.turnPreview('arm_near_up')).rejects.toThrow('돌려 보기(Python)')
    const asked: Parameters<RigTurner>[0][] = []
    session.rigTurner = async (req) => {
      asked.push(req)
      return req.degrees.map(() => new Uint8Array([137, 80, 78, 71]))
    }
    expect((await session.view()).rig?.turnWhy).toBeNull()
    const images = await session.turnPreview('arm_near_up')
    expect(asked.map((r) => [r.bone, r.degrees, r.pose, r.layerId])).toEqual([['arm_near_up', [-15, 0, 15], null, 'rig']])
    expect(images.map((i) => i.label)).toEqual(['가까운 위팔 −15°', '0° · 지금', '가까운 위팔 +15°'])
    expect(images[0].src).toBe('data:image/png;base64,iVBORw==')
    session.rigTurner = async () => [new Uint8Array([1])]
    await expect(session.turnPreview('arm_near_up')).rejects.toThrow('각도 수와 다릅니다')
  })
})

const BLUE = '#2a5a7a'
const POSE = { rot: {}, world: {}, move: {}, ik: {}, attach: {}, order: {} }

async function edit(stage: StageStore<PixelDocument>, build: (doc: PixelDocument) => EditChange[]): Promise<PixelDocument> {
  const doc = (await stage.readDraft()).document
  const saved = await stage.saveEdit({ author: 'human', reason: '시험', baseHash: documentHash(doc), changes: build(doc) })
  if (!saved) throw new Error('바뀐 것이 없습니다')
  return saved.document
}

describe('M5 review fixes', () => {
  it('reopens a rig draft with fractional move and IK coordinates and preserves its hash', async () => {
    const { stage } = await rigAsset('motion-walk', 'biped')
    const pose = { ...POSE, move: { root: { x: 0.25, y: -1.7 } }, ik: { leg: { x: 2.75, y: 3.5 } } }
    const saved = await edit(stage, () => [{ type: 'value', path: ['layers', 0, 'poses'], before: null, after: { f1: pose } }])
    expect((await rigLayer(stage)).poses?.f1).toEqual(pose)
    expect(await hashOf(stage)).toBe(documentHash(saved))

    const anchor = (await rigLayer(stage)).parts[0].anchor
    await expect(edit(stage, () => [{
      type: 'value', path: ['layers', 0, 'parts', 0, 'anchor'], before: { ...anchor }, after: { ...anchor, x: 0.25 }
    }])).rejects.toThrow(/anchor\.x.*정수/)
  })

  it('counts a pose change for the parts it moves even when no cell changes', async () => {
    const { stage } = await rigAsset('motion-walk', 'biped')
    const doc = (await stage.readDraft()).document
    const layer = await rigLayer(stage)
    const posed = (rot: Record<string, number>): PixelDocument => ({ ...doc, layers: [{ ...layer, poses: { f1: { ...POSE, rot } } }] })
    const arm = rigScope(posed({}), posed({ arm_near_up: 5 }))
    expect([...arm.parts]).toEqual(['arm_near_up'])
    expect(scopeProblem(doc, arm, { parts: ['torso'] })).toBe('범위 밖 부위가 바뀝니다: arm_near_up')
    // The neck turns the arm hanging from it too.
    expect([...rigScope(posed({}), posed({ neck: 5 })).parts].sort()).toEqual(['arm_near_up', 'torso'])
    expect(scopeProblem(doc, rigScope(posed({}), posed({ nope: 5 })), { parts: ['torso'] })).toContain('어느 부위를 움직이는지 알 수 없어')
  })

  it('takes only the cells when the person changed the rig during the run', async () => {
    const { lib, assetId } = await rigAsset('06-parts', 'biped')
    const asset = await openAsset(lib, assetId)
    const stage = new StageStore<PixelDocument>(asset, '04-touch')
    const rig = await rigLayer(new StageStore<PixelDocument>(asset, '06-parts'))
    const base = await edit(stage, (d) => [
      { type: 'value', path: ['height'], before: d.height, after: 6 },
      { type: 'value', path: ['layers'], before: d.layers as never, after: [...d.layers, rig] as never }
    ])
    await createAiDraft(asset, '04-touch', 'r1', base)
    const ai = await edit(openAiDraft(asset, '04-touch', 'r1'), (d) => [
      { type: 'value', path: ['palette'], before: d.palette, after: [...d.palette, BLUE] },
      { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 0, y: 0, before: null, after: RED }, { x: 0, y: 3, before: null, after: BLUE }] },
      ...setPartPoint(d, 'rig', 'arm_near_up', 'anchor', { before: { x: 2, y: 2 }, after: { x: 3, y: 2 } })
    ])
    const mine = await edit(stage, (d) => setPartOrder(d, 'rig', 'arm_near_up', { before: 1, after: 0 }))
    const input = { stage, base, ai, ctx: { blobs: asset.blobs }, runId: 'r1', draftHash: documentHash(mine), picks: [], reason: '받아들임' }
    await expect(takeRun(input)).rejects.toThrow('칸만 받거나 실행을 다시 하세요')
    const taken = await takeRun({ ...input, cellsOnly: true })
    expect([taken.taken, taken.skipped, taken.rig]).toEqual([1, 1, false])
    const after = (await stage.readDraft()).document
    const body = after.layers.find((l) => l.id === 'body')
    if (body?.kind !== 'pixel') throw new Error('no body layer')
    const picture = decodePng(await asset.blobs.get(body.cels.f1.image))
    expect([pixelAt(picture, 0, 0), pixelAt(picture, 0, 3)]).toEqual([RED, null])
    expect(after.palette).not.toContain(BLUE)
    const kept = after.layers.find((l) => l.id === 'rig')
    expect(kept?.kind === 'rig-part' ? [kept.parts.map((p) => p.id), kept.parts.find((p) => p.id === 'arm_near_up')?.anchor] : null)
      .toEqual([['arm_near_up', 'torso'], { x: 2, y: 2 }])
  })

  it('keeps rig motion cuts in plan order and the rebuild mark on a copied cut', async () => {
    const { lib, assetId, stage } = await rigAsset('motion-walk', 'biped')
    const session = await EditorSession.open(lib.root, assetId, 'motion-walk')
    const why = '캐릭터 동작의 컷 수와 순서는 동작 화면의 컷 계획을 따릅니다'
    expect((await session.view()).rig?.structureWhy).toBe(why)
    await expect(session.act({ type: 'addFrame', after: 'f1' })).rejects.toThrow(why)
    await edit(stage, () => [{ type: 'value', path: ['layers', 0, 'poses'], before: null, after: { f1: POSE } }])
    const marked = await edit(stage, (d) => setPartPoint(d, 'rig', 'arm_near_up', 'anchor', { before: { x: 2, y: 2 }, after: { x: 2, y: 3 } }))
    const copied = duplicateFrame(marked, 'f1')
    const doc = await edit(stage, () => copied.changes)
    const layer = doc.layers[0]
    expect(layer.kind === 'rig-part' ? layer.needsRebuild : null).toEqual(['f1', copied.frameId])
  })

  it('keeps the existing placements when moving an anchor on a replayed cut', async () => {
    const { stage } = await rigAsset('motion-walk', 'biped')
    const layer = await rigLayer(stage)
    const drawn = layer.frames.f1.map((p) => p.partId === 'arm_near_up' ? { ...p, offset: { x: 0, y: 0 } } : p)
    await edit(stage, () => [
      { type: 'value', path: ['layers', 0, 'frames', 'f1'], before: layer.frames.f1, after: drawn },
      { type: 'value', path: ['layers', 0, 'poses'], before: null, after: { f1: POSE } }
    ])
    await edit(stage, (doc) => setPartPoint(doc, 'rig', 'arm_near_up', 'anchor', {
      before: { x: 2, y: 2 }, after: { x: 3, y: 2 }, keepDrawn: true
    }))
    const after = await rigLayer(stage)
    expect(after.frames.f1.map(({ x, y }) => [x, y])).toEqual(drawn.map(({ x, y }) => [x, y]))
    expect(after.frames.f1.find(({ partId }) => partId === 'arm_near_up')?.offset).toEqual({ x: -1, y: 0 })
    expect(after.parts.find(({ id }) => id === 'arm_near_up')?.pivot).toEqual({ x: 3, y: 2 })
    expect(after.needsRebuild).toEqual(['f1'])
  })

  it('says the directions of a 07 document without a rig layer', async () => {
    const { lib, assetId, stage } = await rigAsset('07-directions', null)
    await edit(stage, () => [{ type: 'value', path: ['directions'], before: null, after: { set: 'top-down', base: 'e', drawn: { n: 'f1' }, flip: { w: 'e' } } }])
    const view = await (await EditorSession.open(lib.root, assetId, '07-directions')).view()
    expect([view.rig, view.directionsText]).toEqual([null, '기준 e · n(컷 1) · w는 e를 뒤집음'])
  })
})

describe('05 joints moved by hand (흠 17)', () => {
  it('asks for 다시 검사 and blocks until the 05 checks judged this very draft', async () => {
    const { lib, assetId, stage } = await rigAsset('05-joints', 'biped')
    const target = { root: lib.root, assetId, stageId: '05-joints' }
    const view = await openStage(target)
    const row = view.checks?.checks.find(({ id }) => id === 'jointsChecked')
    expect(row).toMatchObject({ level: 'block', ok: false, amount: '다시 검사 필요', label: '관절 검사' })
    await saveStageArtifacts(await stageContext(target), (await stage.readDraft()).document, { checks: [], proposals: [] })
    expect((await openStage(target)).checks?.checks.some(({ id }) => id === 'jointsChecked')).toBe(false)
  })
})

describe('M21 W3 cut order reset follows the motion plan', () => {
  /** A motion-walk draft whose one cut was built with the arm behind the body, as its plan pose says. */
  async function plannedMotion(planOrder: Record<string, number>, reconstructed: boolean, rig = rigJson()) {
    const { lib, assetId, stage } = await rigAsset('motion-walk', 'biped', rig)
    const layer = await rigLayer(stage)
    // The build counts every rig.json slot, a hidden one (no picture yet) too.
    const ids = rig.slots.map((slot) => slot.name)
    // What the rig build writes: rank in the plan order minus the 06 position (python/rig_ops.py).
    const ranked = [...ids].sort((a, b) => (planOrder[a] ?? 0) - (planOrder[b] ?? 0) || ids.indexOf(a) - ids.indexOf(b))
    const built = reconstructed ? layer.frames.f1 : layer.frames.f1.map((p) => ({ ...p, z: ranked.indexOf(p.partId) - ids.indexOf(p.partId) }))
    const pose = { ...POSE, order: planOrder }
    await edit(stage, () => [
      { type: 'value', path: ['layers', 0, 'frames', 'f1'], before: layer.frames.f1, after: built },
      { type: 'value', path: ['layers', 0, 'poses'], before: null, after: { f1: pose } }
    ])
    await writeJsonAtomic(settingsPath(stage), { plan: { rig: { poses: [pose], cuts: [{}], ...(reconstructed ? { reconstructed: true } : {}) } } })
    const session = await EditorSession.open(lib.root, assetId, 'motion-walk')
    const order = async () => {
      const now = await rigLayer(stage)
      return rigDrawOrder(now.parts.map((p) => p.id), now.frames.f1).map((p) => p.partId)
    }
    const changed = async () => (await session.view()).frames[0].rigOrderChanged
    return { stage, session, order, changed, built, pose }
  }

  it('marks an untouched model cut as unchanged even when its plan puts the arm behind the body', async () => {
    const { order, changed } = await plannedMotion({ arm_near_up: 0, torso: 1 }, false)
    expect(await order()).toEqual(['arm_near_up', 'torso'])
    expect(await changed()).toBe(false)
  })

  it('puts the arm back behind the body, as planned, after it was moved to the front', async () => {
    const { stage, session, order, changed, built, pose } = await plannedMotion({ arm_near_up: 0, torso: 1 }, false)
    await session.act({ type: 'rigReorder', frameId: 'f1', partId: 'arm_near_up', to: 1, scope: 'frame' })
    expect(await order()).toEqual(['torso', 'arm_near_up'])
    expect(await changed()).toBe(true)
    await session.act({ type: 'rigResetOrder', frameId: 'f1' })
    expect(await order()).toEqual(['arm_near_up', 'torso'])
    expect(await changed()).toBe(false)
    const layer = await rigLayer(stage)
    expect(layer.frames.f1).toEqual(built)
    expect(layer.poses?.f1).toEqual(pose)
  })

  it('counts a hidden slot between the parts the way the build does (리뷰 중간 1)', async () => {
    // Slots [body, hidden, arm], every plan order -1: the build gives the arm z -1, so the arm draws behind the body.
    const base = rigJson()
    const rig: RigFolderJson = {
      ...base,
      bones: [...base.bones, { name: 'tail', parent: 'root', pivot: [2, 4], radius: 1, part: 'tail' }],
      slots: [base.slots[0], { name: 'tail', bone: 'tail', part: null, bones: ['tail'] }, base.slots[1]]
    }
    const { stage, session, order, changed, built, pose } = await plannedMotion({ torso: -1, arm_near_up: -1 }, false, rig)
    expect(built.map((p) => [p.partId, p.z])).toEqual([['torso', 0], ['arm_near_up', -1]])
    expect(await order()).toEqual(['arm_near_up', 'torso'])
    expect(await changed()).toBe(false)
    await session.act({ type: 'rigReorder', frameId: 'f1', partId: 'arm_near_up', to: 1, scope: 'frame' })
    expect(await changed()).toBe(true)
    await session.act({ type: 'rigResetOrder', frameId: 'f1' })
    expect(await order()).toEqual(['arm_near_up', 'torso'])
    expect(await changed()).toBe(false)
    const layer = await rigLayer(stage)
    expect(layer.frames.f1).toEqual(built)
    expect(layer.poses?.f1).toEqual(pose)
  })

  it('still resets to the 06 order for a reconstructed motion and a planned cut without its own order', async () => {
    for (const reconstructed of [true, false]) {
      const { session, order, changed } = await plannedMotion({}, reconstructed)
      await session.act({ type: 'rigReorder', frameId: 'f1', partId: 'torso', to: 1, scope: 'frame' })
      expect(await order()).toEqual(['arm_near_up', 'torso'])
      expect(await changed()).toBe(true)
      await session.act({ type: 'rigResetOrder', frameId: 'f1' })
      expect(await order()).toEqual(['torso', 'arm_near_up'])
      expect(await changed()).toBe(false)
    }
  })
})
