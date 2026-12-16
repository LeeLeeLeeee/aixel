import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { tempLibrary } from './helpers'
import { blocks, mirrorSheet, validateSheet } from '../../src/core/stages/blocks'
import { transferBrush, visibleParts } from '../../src/core/stages/blockJob'
import { snapshot } from '../../src/core/stages/poseTaskWork'
import { createCharacter, TOUCH, PARTS } from '../../src/core/stages/character'
import { readCharacterTasks } from '../../src/core/stages/characterTasks'
import { pixelDocument } from '../../src/core/stages/pictures'
import { rigLayer } from '../../src/core/stages/rigStages'
import { recutPartFence } from '../../src/core/methods/pixel/rigChanges'
import { DIRECTIONS_STAGE } from '../../src/shared/rig'
import { StageStore } from '../../src/core/stage'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { KeyRing } from '../../src/core/ai/keys'
import { createRunner } from '../../src/main/runner/runner'
import { defaultBridge } from '../../src/main/runner/stageBridge'
import { checkBlocks, fillBlocks, type BlockSheet } from '../../src/shared/blocks'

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
})

async function fixture() {
  const lib = await tempLibrary()
  const { asset } = await createCharacter(lib.root, { name: '병정', request: '사람', gameId: null, partRig: 'biped', mannequin: true })
  const box = blankImage(64, 64)
  for (let y = 6; y < 60; y++) for (let x = 26; x < 38; x++) setPixel(box, x, y, '#c0602e')
  const touch = pixelDocument(64, 64, ['#c0602e'], await asset.blobs.put(encodePng(box), 'png'))
  const stage = new StageStore<typeof touch>(asset, TOUCH)
  await stage.createDraft(touch, 'human')
  await stage.commitVersion('human')
  const target = { root: lib.root, assetId: asset.meta.assetId }
  const codex = join(lib.root, 'mock-codex')
  const script = async (cmd: string) => writeFile(codex, '#!/bin/sh\ncat >/dev/null\n' + cmd + '\necho \'{"type":"turn.completed"}\'\n', { mode: 0o755 })
  await script('cp proposal.json result.json')
  const runs = createRunner({ bridge: defaultBridge, keys: new KeyRing(), mcpUrl: async () => '', toolPaths: { codex } })
  const args = [runs, { pythonPath: process.env.AIXEL_TEST_PYTHON }, target] as const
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
  return { touch, choice, view, d, runs, request, wait, save, args, target, asset, script }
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
  const { view, d, save, request, wait, asset, runs, args, target } = await fixture()
  const id = (await request((await save(view.hash)).hash)).runId!
  const next = await wait(id)
  expect(runs.get(id)?.message).toContain('준비')
  expect(next.candidate).toMatchObject({ outside: [], emptyParts: [], problems: [] })
  expect((await snapshot(asset)).parts).toBeFalsy()
  const accept = { runId: id, hash: next.hash, candidateHash: next.candidate!.hash }
  await expect(blocks(...args, 'accept', { ...accept, candidateHash: 'old' })).rejects.toThrow()
  const accepted = await blocks(...args, 'accept', accept)
  expect(accepted).toMatchObject({ accepted: true, runId: null })
  expect(accepted.directions[0].changedIds).toEqual([])
  await expect(blocks(...args, 'accept', accept)).rejects.toThrow()
  const pose = await snapshot(asset)
  expect([pose.model, pose.joints, pose.parts].map(p => p?.origin?.runId)).toEqual([id, id, id])
  expect((await visibleParts(asset, pose.parts!.document)).size).toBe(d.ink.length)
  expect((await readCharacterTasks(target)).pose?.status).toBe('review')
  const edited = structuredClone(pose.parts!.document)
  const left = next.candidate!.parts.find(p => p.blockId === 'arm_l')!.id
  const layer = rigLayer(edited)!
  const shape = layer.shapes.find(s => s.partId === left)!
  shape.touched = true
  const placement = layer.frames[edited.frames[0].id].find(p => p.partId === left)!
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
  expect(result.shapes.find(s => s.id === shape.id)).toEqual(shape)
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
  await script(`python3 - <<'PY'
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
  expect((await snapshot(asset)).parts).toBeFalsy()
}, 30000)

it('사람이 손댄 방향은 기준이 바뀌어도 덮어쓰기 전까지 보존한다', async () => {
  const { touch, asset, args, choice, save, wait, script, d } = await fixture()
  const dirs = new StageStore<typeof touch>(asset, DIRECTIONS_STAGE)
  touch.directions = { set: 'top-down', base: 'e', drawn: { s: touch.frames[0].id }, flip: { w: 'e' } }
  await dirs.createDraft(touch, 'human')
  await dirs.commitVersion('human')
  const initial = await save((await blocks(...args, 'open')).hash)
  const transfer = async (hash: string, overwrite: boolean) => {
    const run = await blocks(...args, 'transfer', { hash, direction: 's', choice, overwrite })
    return wait(run.runId!)
  }
  await script(`python3 - <<'PY'
import json
a=json.load(open('input.json'))['pictures'][0]
blocks=[dict(blockId=b['id'],spans=b['spans']) for b in a['blocks']]
json.dump(dict(transfers=[dict(direction='s',blocks=blocks)]),open('result.json','w'))
PY`)
  const moved = await transfer(initial.hash, false)
  const south = moved.directions.find(t => t.direction === 's')!
  expect(south.state).toBe('transferred')
  expect(moved.directions.find(t => t.direction === 'w')?.mirrorOf).toBe('e')
  south.sheet.paint.brush[26 * 64 + 30] = 'arm_r'
  const edited = await blocks(...args, 'save', { direction: 's', sheet: south.sheet, hash: moved.hash })
  d.sheet.paint.brush[18 * 64 + 28] = 'torso'
  const changed = await save(edited.hash)
  expect(changed.directions.find(t => t.direction === 's')).toMatchObject({ state: 'stale', touched: true })
  await expect(transfer(changed.hash, false)).rejects.toThrow('덮을지')
  const reset = await transfer(changed.hash, true)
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
  const clip = (hidden: boolean, x: number) => recutPartFence(touch, asset, 'parts', 'behind',
    [{ kind: 'rect', center: { x, y: 0 }, width: 1, height: 1 }], hidden)
  expect(await clip(false, 0)).toEqual([])
  const changes = await clip(true, 0)
  expect(changes).toHaveLength(1)
  expect(changes[0]).toMatchObject({ after: { shapes: [{ id: 'behind' }, shapes[1]] } })
  await expect(clip(true, 1)).rejects.toThrow('경계')
  shapes[0].touched = true
  await expect(clip(true, 0)).rejects.toThrow('손으로')
})
