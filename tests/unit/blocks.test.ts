import { blockFileId, replaceBlocks } from '../../src/core/blockRecovery'
import { writeJsonAtomic } from '../../src/core/fsx'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { tempLibrary } from './helpers'
import { blocks, mirrorSheet, validateSheet } from '../../src/core/stages/blocks'
import { transferBrush, visibleParts } from '../../src/core/stages/blockJob'
import { inputDraft } from '../../src/core/stages/state'
import { partsBaseline, poseContext, snapshot } from '../../src/core/stages/poseTaskWork'
import { createCharacter, TOUCH, JOINTS, PARTS } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { body, pixelDocument } from '../../src/core/stages/pictures'
import { saveAssetMeta, openAsset } from '../../src/core/asset'
import { applyValueChange, isValueChange } from '../../src/core/edits'
import { hashJson } from '../../src/core/hash'
import { withStageLock } from '../../src/core/stageLock'
import { claudeArgs } from '../../src/main/runner/launch'
import { modelFit, rigLayer } from '../../src/core/stages/rigStages'
import { directionPlacements } from '../../src/core/stages/directionParts'
import { calculatePoseJoints } from '../../src/core/stages/taskPose'
import { duplicateShape, moveCells, recutPartFence } from '../../src/core/methods/pixel/rigChanges'
import { DIRECTIONS_STAGE, directionPartsStage } from '../../src/shared/rig'
import { StageStore } from '../../src/core/stage'
import { blankImage, decodePng, encodePng, paste, pixelAt, setPixel } from '../../src/core/png'
import { KeyRing } from '../../src/core/ai/keys'
import { createRunner } from '../../src/main/runner/runner'
import { defaultBridge } from '../../src/main/runner/stageBridge'
import { checkBlocks, fillBlocks, type BlockSheet } from '../../src/shared/blocks'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

it('도형은 목록 순서대로 겹치고 붓과 지우개가 우선한다', () => {
  const items = ['arm_r', 'arm_l'].map(id => ({ id, name: id, parent: null }))
  const sheet: BlockSheet = { items, paint: { brush: { 1: 'arm_l', 2: null, 8: 'arm_r' },
    shapes: items.toReversed().map(({id}) => ({ id, blockId: id, kind: 'capsule', center: { x: 1, y: 0 },
      width: 1, height: 4, angle: 90 })) } }
  const ink = [0, 1, 2, 8]
  const check = checkBlocks(sheet, 3, 3, ink)
  expect(check.overlaps).toEqual([{ cell: 0, ids: ['arm_r', 'arm_l'] }])
  expect(check.counts).toEqual({ arm_l: 1, arm_r: 2 })
  expect(check.detached).toEqual([{ id: 'arm_r', cells: [8] }])
  expect(check.empty).toEqual([2])
  expect(fillBlocks(sheet, 3, 3, ink).paint.brush[2]).toBe('arm_l')
  expect(mirrorSheet(sheet, 3).paint.brush[1]).toBe('arm_r')
  expect(mirrorSheet(mirrorSheet(sheet, 3), 3)).toEqual(sheet)
  const wings = ['wingLeft', 'wingRight'].map(id => ({ id, name: id, parent: null }))
  const flipped = mirrorSheet({ items: wings, paint: { brush: { 0: 'wingLeft' }, shapes: [] } }, 3,
    [{ left: 'wingLeft', right: 'wingRight', word: '날개' }])
  expect(flipped.paint.brush[2]).toBe('wingRight')
})

async function fixture() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '병정', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
  const box = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const touch = pixelDocument(64, 64, ['#c0602e', '#ff0000'], await asset.blobs.put(encodePng(box), 'png'))
  const stage = new StageStore<typeof touch>(asset, TOUCH)
  await stage.createDraft(touch, 'human')
  await stage.commitVersion('human')
  const target = { root: lib.root, assetId: asset.meta.assetId }
  const codex = join(lib.root, 'mock-codex')
  const script = async (cmd: string) => writeFile(codex, '#!/bin/sh\ncat >/dev/null\n' + cmd + '\necho \'{"type":"turn.completed"}\'\n', { mode: 0o755 })
  await script('cp proposal.json result.json')
  const options = { resourceRoot: process.cwd(), pythonPath: process.env.AIXEL_TEST_PYTHON }
  const bridge = { ...defaultBridge, tileWorkspaceOptions: async () => options }
  const restart = () => createRunner({ bridge, keys: new KeyRing(), mcpUrl: async () => '', toolPaths: { codex } })
  const runs = restart()
  const args = [runs, options, target] as const
  const view = await blocks(...args, 'open')
  const d = view.directions[0]
  const choice = { tool: 'codex', effort: 'medium', model: null, account: null } as const
  const request = (hash: string) => blocks(...args, 'request', { choice, direction: d.direction, hash })
  const wait = async (id: string) => {
    await expect.poll(() => runs.get(id)?.state, { timeout: 20000 }).not.toMatch(/running|queued/)
    return blocks(...args, 'open')
  }
  const save = (hash: string) => blocks(...args, 'save', { direction: d.direction, sheet: d.sheet, hash })
  for (const c of d.ink) {
    const x = c % 64, y = Math.floor(c / 64)
    d.sheet.paint.brush[c] = y < 16 ? 'head' : y >= 36 ? x < 32 ? 'leg_r' : 'leg_l' : x < 29 ? 'arm_r' : x >= 35 ? 'arm_l' : 'torso'
  }
  return { touch, choice, view, d, runs, restart, request, wait, save, args, target, asset, script }
}

it('빈 곳과 오래된 저장, 순환 연결, 방향의 중복 배정을 막는다', async () => {
  const { view, d, save, request } = await fixture()
  expect(view.accepted).toBe(false)
  await expect(request(view.hash)).rejects.toThrow('비어')
  const { hash } = await save(view.hash)
  expect(hash).not.toBe(view.hash)
  await expect(save(view.hash)).rejects.toThrow('다시 열어')
  const block = { blockId: 'head', spans: [[6, 26, 27], [6, 27, 28]] as [number, number, number][] }
  expect(() => transferBrush(d, { direction: d.direction, blocks: [block] })).toThrow()
  d.sheet.items.push({ id: 'tail', name: '꼬리', parent: 'tail' })
  expect(() => validateSheet(d.sheet, d, d.sheet.items.slice(0, -1))).toThrow()
})

it('빈 작업에서 후보를 받아 자세 검사를 남기고 중복 받기를 막는다', async () => {
  const { view, d, save, request, wait, asset, runs, restart, args, target, script } = await fixture()
  await script(`"$AIXEL_TEST_PYTHON" - <<'PY'
import json
d=json.load(open('proposal.json'))
d['fit']['ground']['x']=31.5
json.dump(d,open('result.json','w'))
PY`)
  const id = (await request((await save(view.hash)).hash)).runId!
  const next = await wait(id)
  expect(runs.get(id)?.message).toContain('준비')
  expect((await runs.queue(target.root)).pending.map(r => r.runId)).toEqual([id])
  expect((await restart().queue(target.root)).pending.map(r => r.runId)).toEqual([id])
  expect(next.candidate).toMatchObject({ outside: [], emptyParts: [], problems: [] })
  expect((await snapshot(asset)).parts).toBeFalsy()
  const accept = { runId: id, hash: next.hash, candidateHash: next.candidate!.hash }
  await expect(blocks(...args, 'accept', { ...accept, candidateHash: 'old' })).rejects.toThrow()
  const accepted = await blocks(...args, 'accept', accept)
  expect(accepted).toMatchObject({ accepted: true, runId: null })
  expect((await runs.queue(target.root)).pending).toEqual([])
  expect(accepted.directions[0].changedIds).toEqual([])
  await expect(blocks(...args, 'accept', accept)).rejects.toThrow()
  const pose = await snapshot(asset)
  expect(modelFit(pose.model!.document).ground.x).toBe(31.5)
  await script('cp proposal.json result.json')
  expect([pose.model, pose.joints, pose.parts].map(p => p?.origin?.runId)).toEqual([id, id, id])
  expect((await visibleParts(asset, pose.parts!.document)).size).toBe(d.ink.length)
  expect((await readCharacterTasks(target)).pose?.status).toBe('review')
  const edited = structuredClone(pose.parts!.document)
  const left = next.candidate!.parts.find(p => p.blockId === 'arm_l')!.id
  const layer = rigLayer(edited)!
  const shape = layer.shapes.find(s => s.partId === left)!
  shape.touched = true
  const placement = layer.frames[edited.frames[0].id].find(p => p.partId === left)!
  const source = decodePng(await asset.blobs.get(shape.image))
  const painted = blankImage(source.width + 1, source.height)
  paste(painted, source, 1, 0)
  placement.x--
  const cell = next.candidate!.parts.find(p => p.id === left)!.cells[0]
  const x = cell % 64 - placement.x, y = Math.floor(cell / 64) - placement.y
  setPixel(painted, x, y, '#ff0000')
  placement.swap['#ff0000'] = '#c0602e'
  shape.image = await asset.blobs.put(encodePng(painted), 'png')
  layer.guides = { v: 1, touch: next.touch, width: 64, height: 64, direction: d.direction, bodyPlan: null,
    groups: [{ id: 'left', parts: [left], shapes: [{ kind: 'circle', center: { x: 36, y: 20 }, radius: 4 }] }] }
  await new StageStore(asset, PARTS).replaceDraft(edited, 'human', pose.parts!.origin!, pose.parts!)
  const current = await blocks(...args, 'open')
  d.sheet.paint.brush[18 * 64 + 28] = 'torso'
  const saved = await save(current.hash)
  expect(saved.directions[0].changedIds.sort()).toEqual(['arm_r', 'torso'])
  const runId = (await request(saved.hash)).runId!
  const second = await wait(runId)
  expect(second.candidate?.problems).toEqual([])
  await blocks(...args, 'accept', { runId, hash: second.hash, candidateHash: second.candidate!.hash })
  const after = (await snapshot(asset)).parts!
  expect(after.origin?.runId).toBe(runId)
  const result = rigLayer(after.document)!
  expect(result.guides).toEqual(layer.guides)
  const savedShape = result.shapes.find(s => s.id === shape.id)!
  expect(pixelAt(decodePng(await asset.blobs.get(savedShape.image)), x, y)).toBe('#ff0000')
  expect(savedShape).toEqual(shape)
  expect(result.frames[after.document.frames[0].id].find(p => p.partId === left)).toEqual(placement)
}, 30000)

it('추가 덩어리도 부모 관절을 따라가는 부위로 만든다', async () => {
  const { view, d, save, request, wait, runs } = await fixture()
  d.sheet.items.push({ id: 'tail', name: '꼬리', parent: 'torso' })
  d.sheet.paint.brush[32 * 64 + 32] = 'tail'
  const id = (await request((await save(view.hash)).hash)).runId!
  const next = await wait(id)
  expect(runs.get(id)?.message).toContain('준비')
  expect(next.candidate?.problems).toEqual([])
  expect(next.candidate?.parts.find(p => p.id === 'tail')?.cells).toEqual([32 * 64 + 32])
}, 30000)

it('중단과 실패는 작업본을 남기지 않고 잘못된 관절과 빈 부위는 받지 않는다', async () => {
  const { view, save, request, wait, asset, runs, script, args } = await fixture()
  const { hash } = await save(view.hash)
  await script('sleep 5')
  const first = (await request(hash)).runId!
  await runs.cancel(first)
  expect((await wait(first)).runId).toBeNull()
  await script('exit 1')
  const second = (await request(hash)).runId!
  expect((await wait(second)).runId).toBeNull()
  expect(runs.get(second)?.state).toBe('failed')
  await script(`"$AIXEL_TEST_PYTHON" - <<'PY'
import json
d=json.load(open('proposal.json'))
d['answer']['joints'][0]['point']['x']=-1
d['answer']['parts'][0]['spans']=[]
json.dump(d,open('result.json','w'))
PY`)
  const runId = (await request(hash)).runId!
  const { candidate } = await wait(runId)
  expect(candidate?.outside).toHaveLength(1)
  expect(candidate?.emptyParts).toHaveLength(1)
  await expect(blocks(...args, 'accept', { hash, runId, candidateHash: candidate!.hash })).rejects.toThrow('고쳐')
  expect((await blocks(...args, 'discard', { hash, runId })).candidate).toBeNull()
  expect((await runs.queue(args[2].root)).pending).toEqual([])
  expect((await snapshot(asset)).parts).toBeFalsy()
}, 30000)

it('사람이 손댄 방향은 기준이 바뀌어도 덮어쓰기 전까지 보존한다', async () => {
  const { touch, asset, args, choice, save, wait, script, d, runs } = await fixture()
  const dirs = new StageStore<typeof touch>(asset, DIRECTIONS_STAGE)
  touch.directions = { set: 'top-down', base: 'e', drawn: { s: touch.frames[0].id }, flip: { w: 'e' } }
  await dirs.createDraft(touch, 'human')
  await dirs.commitVersion('human')
  d.sheet.items.push({ id: 'tail', name: '꼬리', parent: 'torso' })
  const initial = await save((await blocks(...args, 'open')).hash)
  const transfer = async (hash: string, overwrite: boolean) => {
    const run = await blocks(...args, 'transfer', { hash, direction: 's', choice, overwrite })
    expect(runs.get(run.runId!)?.task).toMatchObject({ kind: 'blocks', transfer: true })
    return wait(run.runId!)
  }
  await script(`"$AIXEL_TEST_PYTHON" - <<'PY'
import json
a=json.load(open('input.json'))['pictures'][0]
blocks=[dict(blockId=b['id'],spans=b['spans']) for b in a['blocks']]
json.dump(dict(transfers=[dict(direction='s',blocks=blocks)]),open('result.json','w'))
PY`)
  const moved = await transfer(initial.hash, false)
  const south = moved.directions.find(t => t.direction === 's')!
  expect(south.state).toBe('transferred')
  expect(moved.directions.find(t => t.direction === 'w')?.mirrorOf).toBe('e')
  const book = join(asset.dir, 'blocks', 'v1', moved.touch.version + '-' + moved.touch.hash, 'book.json')
  const saved = await readFile(book, 'utf8')
  expect(JSON.parse(saved).pending).toBeUndefined()
  await withStageLock(join(asset.dir, '.stage-graph-lock'), () => blocks(...args, 'open'))
  expect(await readFile(book, 'utf8')).toBe(saved)
  south.sheet.paint.brush[26 * 64 + 30] = 'tail'
  const edited = await blocks(...args, 'save', { direction: 's', sheet: south.sheet, hash: moved.hash })
  d.sheet.paint.brush[18 * 64 + 28] = 'torso'
  const tail = d.sheet.items.pop()!
  await expect(save(edited.hash)).rejects.toThrow('다른 방향')
  d.sheet.items.push(tail)
  touch.directions.flip = {}
  await dirs.replaceDraft(touch, 'human', { inputs: [], startedFrom: null }, await dirs.readDraft())
  await dirs.commitVersion('human')
  const reopened = await blocks(...args, 'open')
  expect(reopened.directions.find(t => t.direction === 's')!.sheet.paint.brush[26 * 64 + 30]).toBe('tail')
  const changed = await save(reopened.hash)
  expect(changed.directions.find(t => t.direction === 's')).toMatchObject({ state: 'stale', touched: true })
  await expect(transfer(changed.hash, false)).rejects.toThrow('덮을지')
  const savedDoc = structuredClone(touch)
  const layer = touch.layers[0]
  if (layer.kind !== 'pixel') throw new Error('그림이 없습니다.')
  const image = decodePng(await asset.blobs.get(layer.cels.f1.image))
  setPixel(image, 30, 26, '#ff0000')
  layer.cels.f1.image = await asset.blobs.put(encodePng(image), 'png')
  await dirs.replaceDraft(touch, 'human', { inputs: [], startedFrom: null }, await dirs.readDraft())
  await dirs.commitVersion('human')
  d.sheet.items.pop()
  const deleted = await save((await blocks(...args, 'open')).hash)
  expect(deleted.directions.find(t => t.direction === 's')?.state).toBe('waiting')
  d.sheet.items.push(tail)
  await save(deleted.hash)
  await dirs.replaceDraft(savedDoc, 'human', { inputs: [], startedFrom: null }, await dirs.readDraft())
  await dirs.commitVersion('human')
  const restored = await blocks(...args, 'open')
  expect(restored.directions.find(t => t.direction === 's')!.sheet.paint.brush[26 * 64 + 30]).toBe('tail')
  const reset = await transfer(restored.hash, true)
  expect(reset.directions.find(t => t.direction === 's')).toMatchObject({ state: 'transferred', touched: false })
}, 30000)

it('한 부위 울타리는 가려진 칸을 선택해서 지우고 다른 부위와 손수정을 보호한다', async () => {
  const { asset, touch } = await fixture()
  const image = blankImage(2, 1)
  setPixel(image, 0, 0, '#c0602e')
  setPixel(image, 1, 0, '#c0602e')
  const blob = await asset.blobs.put(encodePng(image), 'png')
  const ids = ['behind', 'front']
  const shapes = ids.map(id => ({ id, partId: id, image: blob, name: id, touched: false }))
  const origin = { x: 0, y: 0 }
  touch.layers.push({ kind: 'rig-part', id: 'parts', name: '부위', visible: true, shapes,
    parts: ids.map(id => ({ id, name: id, anchor: origin, pivot: origin, parent: null })),
    frames: { [touch.frames[0].id]: ids.map((id, z) => ({ partId: id, shapeId: id, x: z, y: 0, z, swap: {} })) } })
  const outside = structuredClone(touch)
  const places = rigLayer(outside)!.frames.f1
  places[0].x = 64
  places[1].x = -2
  places[1].y = 1
  expect((await visibleParts(asset, outside)).size).toBe(0)
  const clip = (hidden: boolean, x: number, hiddenPartIds?: string[]) => recutPartFence(touch, asset, 'parts', 'behind',
    [{ kind: 'rect', center: { x, y: 0 }, width: 1, height: 1 }], hidden, hiddenPartIds)
  expect(await clip(false, 0)).toEqual([])
  const changes = await clip(true, 0)
  expect(changes).toHaveLength(1)
  expect(await clip(false, 0, ['front'])).toEqual(changes)
  expect(await clip(false, 0, ['other'])).toEqual([])
  expect(changes[0]).toMatchObject({ after: { shapes: [{ id: 'behind' }, shapes[1]] } })
  if (!isValueChange(changes[0])) throw new Error('부위 변경이 없습니다.')
  const clipped = rigLayer(applyValueChange(touch, changes[0], 'forward'))!
  const pixels = decodePng(await asset.blobs.get(clipped.shapes[0].image))
  expect(pixelAt(pixels, 0, 0)).toBe('#c0602e')
  expect(pixelAt(pixels, 1, 0)).toBeNull()
  await expect(clip(true, 1)).rejects.toThrow('경계')
  shapes[0].touched = true
  await expect(clip(true, 0)).rejects.toThrow('손으로')
  await expect(clip(false, 0, ['front'])).rejects.toThrow('손으로')
})

it('Claude는 그림을 파일로 읽고 셸 없이 결과만 쓴다', () => {
  const args = claudeArgs({ prompt: 'test', cwd: '/work', write: ['/work'], standalone: true, blocks: true,
    mcpUrl: '', token: '', design: false, commands: [], choice: { tool: 'claude', model: null, account: null, effort: 'medium' } })
  expect(args[args.indexOf('--append-system-prompt') + 1]).toContain('result.json')
  expect(args).toContain('Read')
  expect(args.some(a => a.startsWith('Write('))).toBe(true)
  expect(args.some(a => a.startsWith('Bash('))).toBe(false)
})

it('받다가 종료되면 다시 열 때 작업본과 선택, 덩어리를 함께 되돌린다', async () => {
  const { asset, view, save, args } = await fixture()
  const saved = await save(view.hash)
  const path = 'blocks/v1/' + view.touch.version + '-' + view.touch.hash + '/book.json'
  const book = JSON.parse(await readFile(join(asset.dir, path), 'utf8'))
  const entries = [{ path, before: book }, { path: '.pose-choices.json', before: null },
    { path: 'stages/mannequin/draft.json', before: null }, { path: 'stages/05-joints/draft.json', before: null }]
  for (const entry of entries) {
    const file = join(asset.dir, entry.path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, '{}')
  }
  await writeJsonAtomic(join(asset.dir, '.blocks-rollback.json'), await Promise.all(entries.map(async entry =>
    ({ ...entry, afterHash: hashJson({}), fileId: await blockFileId(join(asset.dir, entry.path)) }))))
  await openAsset(asset.lib, asset.meta.assetId)
  expect((await blocks(...args, 'open')).hash).toBe(saved.hash)
  for (const entry of entries.slice(1)) await expect(readFile(join(asset.dir, entry.path))).rejects.toMatchObject({ code: 'ENOENT' })
})

it('이전 손질을 고르면 최신 그림 후보를 막고 선택한 판을 받은 뒤에도 유지한다', async () => {
  const { asset, touch, view, save, request, wait, args } = await fixture()
  const accept = async (hash: string) => {
    const runId = (await request(hash)).runId!
    const next = await wait(runId)
    return { hash: next.hash, runId, candidateHash: next.candidate!.hash }
  }
  await blocks(...args, 'accept', await accept((await save(view.hash)).hash))
  const stage = new StageStore(asset, TOUCH)
  touch.palette.push('#ffeeee')
  await stage.replaceDraft(touch, 'human', { inputs: [], startedFrom: null }, await stage.readDraft())
  await stage.commitVersion('human')
  const latest = await blocks(...args, 'open')
  const stale = await accept((await save(latest.hash)).hash)
  await writeFile(join(asset.dir, '.pose-choices.json'), JSON.stringify({ previous: latest.touch, previousUsed: view.touch }))
  await expect(blocks(...args, 'accept', stale)).rejects.toThrow('다시 열어')
  const selected = await blocks(...args, 'open')
  expect(selected.touch).toEqual(view.touch)
  const accepted = await blocks(...args, 'accept', await accept(selected.hash))
  expect(accepted.touch).toEqual(view.touch)
  expect((await snapshot(asset)).used).toEqual(view.touch)
}, 30000)

it('새 방향을 자동으로 옮기고 재요청 때 부위 기준본과 손으로 옮긴 관절을 쓴다', async () => {
  const { asset, touch, choice, script, args, save, wait, d, runs, view } = await fixture()
  asset.meta.directionSet = 'top-down'
  asset.meta.directionParts = ['s']
  await saveAssetMeta(asset)
  const dirs = new StageStore<typeof touch>(asset, DIRECTIONS_STAGE)
  const model = await inputDraft(await poseContext(asset, 'mannequin'), [view.touch])
  const placements = directionPlacements(modelFit(model), 'e', ['s'], await body(asset, touch))
  touch.directions = { set: 'top-down', base: 'e', drawn: { s: touch.frames[0].id }, flip: {}, placements }
  await dirs.createDraft(touch, 'human')
  await dirs.commitVersion('human')
  await script(`"$AIXEL_TEST_PYTHON" - <<'PY'
import json
d=json.load(open('proposal.json'))
a=json.load(open('input.json'))['pictures'][0]
d['transfers'][0]['blocks']=[dict(blockId=b['id'],spans=b['spans']) for b in a['blocks']]
json.dump(d,open('result.json','w'))
PY`)
  const accept = async (hash: string, direction: 'e' | 's') => {
    const runId = (await blocks(...args, 'request', { hash, direction, choice })).runId!
    const next = await wait(runId)
    expect(runs.get(runId)?.state).toBe('done')
    expect(next.candidate).toMatchObject({ problems: [], outside: [] })
    return blocks(...args, 'accept', { hash: next.hash, runId, candidateHash: next.candidate!.hash })
  }
  const base = await accept((await save((await blocks(...args, 'open')).hash)).hash, 'e')
  expect(base.directions.find(t => t.direction === 's')?.state).toBe('transferred')
  await new StageStore(asset, 'mannequin').commitVersion('human')
  await script('cp proposal.json result.json')
  await accept((await blocks(...args, 'open')).hash, 's')
  const stage = new StageStore<typeof touch>(asset, directionPartsStage('s'))
  const draft = await stage.readDraft()
  expect(await partsBaseline(asset, draft, null)).toBeTruthy()
  expect(rigLayer(draft.document)!.skeleton!.groundY).toBe(placements.s!.target.bottom - 1)
  const edited = structuredClone(draft.document)
  const bone = rigLayer(edited)!.skeleton!.bones.find(b => b.partId.startsWith('arm_l'))!
  const point = { x: bone.pivot.x === 36 ? 35 : 36, y: 20 }
  bone.pivot = point
  await stage.replaceDraft(edited, 'human', draft.origin!, draft)
  const current = await blocks(...args, 'open')
  d.sheet.paint.brush[18 * 64 + 28] = 'torso'
  const changed = await blocks(...args, 'save', { hash: current.hash, direction: 's', sheet: d.sheet })
  const result = await accept(changed.hash, 's')
  expect(result.runId).toBeNull()
  expect(rigLayer((await stage.readDraft()).document)!.skeleton!.bones.find(b => b.id === bone.id)?.pivot).toEqual(point)
}, 40000)

it('일반 모형 실행을 시작해도 덩어리 실행이 취소되지 않는다', async () => {
  const { asset, runs, target, choice, script, request, view, save } = await fixture()
  await script('sleep 4')
  const first = (await request((await save(view.hash)).hash)).runId!
  try {
    const modelDoc = await inputDraft(await poseContext(asset, 'mannequin'), [view.touch])
    await new StageStore(asset, 'mannequin').createDraft(modelDoc, 'human', { inputs: [view.touch], startedFrom: view.touch })
    const model = await runs.start({ target: { ...target, stageId: 'mannequin' }, task: { kind: 'stage' },
      worker: { type: 'cli', choice }, seenDraftHash: null })
    if (!model.ok) throw new Error(model.error)
    await runs.cancel(model.run.runId)
    expect(['running', 'queued']).toContain(runs.get(first)?.state)
  } finally {
    await runs.cancel(first)
  }
}, 15000)

it('이전 칠을 합친 결과가 후보와 다르면 받기를 막고 원래 작업본을 남긴다', async () => {
  const { asset, args, view, save, request, wait } = await fixture()
  const first = (await request((await save(view.hash)).hash)).runId!
  const next = await wait(first)
  await blocks(...args, 'accept', { hash: next.hash, runId: first, candidateHash: next.candidate!.hash })
  const original = (await snapshot(asset)).parts!
  const edited = structuredClone(original.document)
  const layer = rigLayer(edited)!
  const placement = layer.frames[edited.frames[0].id][0]
  placement.swap['#c0602e'] = '#ff0000'
  const before = await new StageStore(asset, PARTS).replaceDraft(edited, 'human', original.origin!, original)
  const runId = (await request((await blocks(...args, 'open')).hash)).runId!
  const second = await wait(runId)
  await expect(blocks(...args, 'accept', { hash: second.hash, runId, candidateHash: second.candidate!.hash })).rejects.toThrow('후보와 달라')
  expect((await snapshot(asset)).parts).toEqual(before)
}, 30000)

it('첫 덩어리 받기에서 직접 옮긴 관절 끝점을 유지한다', async () => {
  const { asset, args, touch, view, save, request, wait } = await fixture()
  const model = await inputDraft(await poseContext(asset, 'mannequin'), [view.touch])
  const origin = { inputs: [view.touch], startedFrom: view.touch }
  await new StageStore(asset, 'mannequin').createDraft(model, 'human', origin)
  const { document } = await calculatePoseJoints({ asset, model, touch }, args[1])
  const ik = rigLayer(document)!.skeleton!.ik
  const chain = Object.keys(ik)[0]
  ik[chain].end.x += 2
  await new StageStore(asset, JOINTS).createDraft(document, 'human', origin)
  const runId = (await request((await save((await blocks(...args, 'open')).hash)).hash)).runId!
  const next = await wait(runId)
  await blocks(...args, 'accept', { hash: next.hash, runId, candidateHash: next.candidate!.hash })
  const joints = (await snapshot(asset)).joints!
  expect(joints.origin?.runId).toBe(runId)
  expect(rigLayer(joints.document)!.skeleton!.ik[chain].end).toEqual(ik[chain].end)
}, 30000)

it('바꾼 팔의 복제 모양과 그대로 둔 팔 안에서 옮긴 경계를 함께 유지한다', async () => {
  const { asset, args, view, d, save, request, wait } = await fixture()
  const first = (await request((await save(view.hash)).hash)).runId!
  const next = await wait(first)
  await blocks(...args, 'accept', { hash: next.hash, runId: first, candidateHash: next.candidate!.hash })
  const original = (await snapshot(asset)).parts!
  let doc = original.document
  const layer = rigLayer(doc)!
  const parts = next.candidate!.parts
  const right = parts.find(p => p.blockId === 'arm_r')!
  const shape = layer.shapes.find(s => s.partId === right.id)!
  const left = parts.filter(p => p.blockId === 'arm_l').sort((a, b) => b.cells.length - a.cells.length)
  const cell = left[0].cells[0]
  const moves = await moveCells(doc, asset, layer.id, doc.frames[0].id, left[1].id,
    [{ x: cell % 64, y: Math.floor(cell / 64), from: left[0].id }])
  for (const change of moves) {
    if (!isValueChange(change)) throw new Error('경계 변경이 없습니다.')
    doc = applyValueChange(doc, change, 'forward')
  }
  const copy = duplicateShape(doc, layer.id, shape.id, 'copy')
  const clone = copy.changes[0]
  if (!isValueChange(clone)) throw new Error('복제 모양이 없습니다.')
  doc = applyValueChange(doc, clone, 'forward')
  await new StageStore(asset, PARTS).replaceDraft(doc, 'human', original.origin!, original)
  d.sheet.paint.brush[18 * 64 + 28] = 'torso'
  const runId = (await request((await save((await blocks(...args, 'open')).hash)).hash)).runId!
  const second = await wait(runId)
  expect(second.candidate?.parts.find(p => p.id === left[1].id)?.cells).toContain(cell)
  await blocks(...args, 'accept', { hash: second.hash, runId, candidateHash: second.candidate!.hash })
  const after = (await snapshot(asset)).parts!
  expect(after.origin?.runId).toBe(runId)
  expect((await visibleParts(asset, after.document)).get(cell)?.id).toBe(left[1].id)
  expect(rigLayer(after.document)!.shapes.find(s => s.id === copy.shapeId)).toEqual(rigLayer(doc)!.shapes.find(s => s.id === copy.shapeId))
}, 30000)

it('받기 중단 뒤 다른 창에서 고친 목록을 복구 기록으로 덮지 않는다', async () => {
  const { asset, view, save } = await fixture()
  await save(view.hash)
  const path = 'blocks/v1/' + view.touch.version + '-' + view.touch.hash + '/book.json'
  const file = join(asset.dir, path)
  const before = JSON.parse(await readFile(file, 'utf8'))
  const choices = join(asset.dir, '.pose-choices.json')
  await writeFile(choices, '{}')
  await writeFile(join(asset.dir, '.blocks-rollback.json'), JSON.stringify([
    { path: '.pose-choices.json', before: null, afterHash: hashJson({}), fileId: await blockFileId(choices) }, { path, before }
  ]))
  const current = JSON.stringify({ ...before, items: [{ id: 'hat', name: '모자', parent: null }] })
  await writeFile(file, current)
  await expect(openAsset(asset.lib, asset.meta.assetId)).rejects.toThrow(/충돌/)
  expect(await readFile(file, 'utf8')).toBe(current)
  await expect(readFile(choices)).rejects.toMatchObject({ code: 'ENOENT' })
  await openAsset(asset.lib, asset.meta.assetId)
  expect(await readFile(file, 'utf8')).toBe(current)
})

it('먼저 연 작업본도 잠금을 기다리는 사이 중단된 받기를 먼저 복구한다', async () => {
  const { asset } = await fixture()
  const lock = join(asset.dir, '.stage-graph-lock')
  const path = '.pose-choices.json'
  const file = join(asset.dir, path)
  let waiting: Promise<string> | undefined
  await withStageLock(lock, async () => {
    waiting = withStageLock(lock, async () => {
      const visible = await readFile(file, 'utf8')
      await writeFile(file, '{"step":3}')
      return visible
    })
    await writeFile(file, '{"step":2}')
    await writeFile(join(asset.dir, '.blocks-rollback.json'), JSON.stringify([
      { path, before: { step: 1 }, afterHash: hashJson({ step: 2 }), fileId: await blockFileId(file) }
    ]))
  })
  expect(JSON.parse(await waiting!)).toEqual({ step: 1 })
  await openAsset(asset.lib, asset.meta.assetId)
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ step: 3 })
})

it('덩어리 열기는 받기 중간의 목록을 읽지 않는다', async () => {
  const { asset, args, view, save } = await fixture()
  const saved = await save(view.hash)
  const file = join(asset.dir, 'blocks/v1', view.touch.version + '-' + view.touch.hash, 'book.json')
  const latest = await readFile(file, 'utf8')
  let read: Promise<string> | undefined
  let done = false
  await withStageLock(join(asset.dir, '.blocks-lock'), async () => {
    await writeFile(file, '{}')
    read = blocks(...args, 'open').then(result => result.hash, () => '읽기 실패').finally(() => { done = true })
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(done).toBe(false)
    await writeFile(file, latest)
  })
  expect(await read).toBe(saved.hash)
})

it('받기 직후 같은 내용의 다른 파일이 생기면 덮지 않고 받기가 쓴 파일만 복구한다', async () => {
  const { asset, view } = await fixture()
  const file = join(asset.dir, 'blocks/v1', view.touch.version + '-' + view.touch.hash, 'book.json')
  const choices = join(asset.dir, '.pose-choices.json')
  await writeJsonAtomic(choices, { step: 1 })
  await expect(replaceBlocks(asset.dir, [], file, async hooks => {
    await writeJsonAtomic(choices, { step: 2 }, hooks)
    await writeJsonAtomic(file, { step: 2 }, hooks)
    await writeJsonAtomic(file, { step: 2 })
    throw new Error('받기 중단')
  })).rejects.toThrow(/충돌/)
  await openAsset(asset.lib, asset.meta.assetId)
  expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ step: 2 })
  expect(JSON.parse(await readFile(choices, 'utf8'))).toEqual({ step: 1 })
})
