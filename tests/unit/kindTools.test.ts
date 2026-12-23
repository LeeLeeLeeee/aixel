import { execFile } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { KeyRing } from '../../src/core/ai/keys'
import { callTool } from '../../src/core/ai/tools'
import { compareRun, createAiDraft, openAiDraft, readAiBase, takeRun } from '../../src/core/aiDraft'
import { completeKindStageCli, prepareKindStageCli } from '../../src/core/kinds/draw'
import { checkEffect } from '../../src/core/kinds/effectChecks'
import { kindExporter } from '../../src/core/kinds/export'
import type { KindPyRequest, KindPySpec } from '../../src/core/kinds/folder'
import { finishEdit } from '../../src/core/kinds/finishChanges'
import { framePng, prepareKindPython, runKindPython } from '../../src/core/kinds/run'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { acceptPixelStage, prepareStageRun, runPixelStage } from '../../src/core/stages/runs'
import { openStage, versionRef } from '../../src/core/stages/state'
import { WEAPON_POSES, type KindFinish } from '../../src/shared/kinds'
import type { RunStartRequest } from '../../src/shared/runs'
import { DARK, RED, tempDir, tempLibrary } from './helpers'
import { requirePrereqs } from '../testPrereqs'

requirePrereqs('python')

const pythonPath = process.env.AIXEL_TEST_PYTHON
const resourceRoot = process.cwd()
const criteria: KindPySpec['criteria'] = { palette: { colors: [DARK] }, outline: 'darkest' }
const iconSpec: KindPySpec = { kind: 'item', char: 'item', item: { size: 16, held: true }, criteria }
type Point = [number, number]

const worker = { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } } as const

function line(grip: Point, tip: Point) {
  const image = blankImage(16, 16)
  for (let i = 0; i <= 8; i++) {
    const x = Math.round(grip[0] + (tip[0] - grip[0]) * i / 8)
    const y = Math.round(grip[1] + (tip[1] - grip[1]) * i / 8)
    setPixel(image, x, y, DARK)
  }
  return encodePng(image)
}

it('05 잡는 점, 06 그리기와 점 찍기에 서로 다른 범위를 적용합니다', async () => {
  const { root } = await tempLibrary()
  const rod = blankImage(32, 32)
  for (let x = 6; x <= 25; x++) for (const y of [15, 16]) setPixel(rod, x, y, DARK)
  const { asset: holder } = await createCharacter(root, { name: '기사', request: '칼을 드는 기사', gameId: null })
  const { asset } = await createKindAsset({ root, name: '칼', request: '짧은 칼', gameId: null,
    settings: { kind: 'item', item: { size: 32, held: true, madeFor: holder.meta.assetId } } })
  const prepare = (stageId: string, seenDraftHash: string | null = null, task: RunStartRequest['task'] = { kind: 'stage' }) =>
    prepareStageRun({ worker, target: { root, assetId: asset.meta.assetId, stageId }, task, seenDraftHash })
  const painted: RunStartRequest['task'] = { kind: 'redo', redo: { kind: 'painted', reason: '칼날을 늘려 주세요', cells: [{ x: 1, y: 1 }] } }
  await expect(prepare('05-item', null, painted))
    .rejects.toThrow('그림은 손질에서 고쳐 주세요')
  await expect(prepare('06-poses', null, painted))
    .rejects.toThrow('자세는 칠한 곳만 다시 그리지 않습니다')
  await expect(prepare('06-poses', null, { kind: 'redo', redo: { kind: 'reason', reason: '칼날을 늘려 주세요' } }))
    .rejects.toThrow('다시 요청할 작업본이 없습니다')

  const base = pixelDocument(32, 32, [DARK], await asset.blobs.put(encodePng(rod), 'png'))
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(base, 'human', { inputs: [], startedFrom: null })
  const touchRef = versionRef(asset, await touch.commitVersion('human'))
  const item = new StageStore<PixelDocument>(asset, '05-item')
  await item.createDraft({ ...base, finish: { kind: 'item', grip: { x: 8, y: 15 } } }, 'human', { inputs: [touchRef], startedFrom: touchRef })
  const grip = await prepare('05-item', documentHash((await item.readDraft()).document))
  expect(grip).toMatchObject({ aiDraft: { from: 'draft' }, scope: { cells: false, finish: { kind: 'grip' } } })
  const python = await prepareKindPython(grip, { ...base, finish: { kind: 'item', grip: { x: 1, y: 1 } } }, 'item')
  expect(python.request.args).toMatchObject({ madeFor: true })
  expect(python.pictures['character.png']).toBeUndefined()
  const itemRef = versionRef(asset, await item.commitVersion('human'))
  const drawing = await prepare('06-poses', null, { kind: 'stage', drawPoses: true })
  expect(drawing).toMatchObject({ aiDraft: { from: 'document' }, scope: { cells: true, finish: null } })
  const dir = await tempDir()
  const run = await prepareKindStageCli(drawing, dir)
  // W174: no picture is generated; the poses are painted on the icon's own grid.
  expect(run).toMatchObject({ direct: true, write: true, images: [join(dir, 'base-big.png')] })
  expect(run).not.toHaveProperty('draws')
  expect(run?.prompt).toContain('out/cut-4.png')
  expect(run?.prompt).toContain('네 자세에서 똑같이')
  expect(run?.prompt).not.toMatch(/undefined|\{\{/)
  if (drawing.aiDraft?.from !== 'document') throw new Error('자세를 그릴 문서가 필요합니다.')
  const poses = drawing.aiDraft.document
  const store = new StageStore<PixelDocument>(asset, '06-poses')
  await store.createDraft(poses, 'human', { inputs: [itemRef], startedFrom: itemRef })
  const seen = documentHash((await store.readDraft()).document)
  const points = await prepare('06-poses', seen, { kind: 'stage', drawPoses: true })
  expect(points).toMatchObject({ aiDraft: { from: 'draft' }, scope: { cells: false, finish: { kind: 'poses', poses: [...WEAPON_POSES] } } })
  // 흠 5: 점 찍기 실행은 들 캐릭터와 05 확정 아이콘 값을 받습니다.
  const pointRun = await prepareKindStageCli(points, await tempDir())
  expect(pointRun).toMatchObject({ withMcp: true, images: [expect.stringMatching(/icon\.png$/)] })
  expect(pointRun?.prompt).toContain('들 캐릭터: 기사 · 확정한 그림이 없어 키를 견줄 수 없습니다')
  expect(pointRun?.prompt).toMatch(/05 확정 아이콘: .*icon\.png · 32×32 · 잡는 점 /)
  // 「이유만 적고 다시」 marks the points again with the reason; it never draws.
  const reason = await prepare('06-poses', seen, { kind: 'redo', redo: { kind: 'reason', reason: '칼끝을 더 위로' } })
  expect(reason).toMatchObject({ aiDraft: { from: 'draft' }, scope: { cells: false, finish: { kind: 'poses', poses: [...WEAPON_POSES] } } })
  expect(reason.prompt).toContain('칼끝을 더 위로')
  // 「정한 컷만 다시」 draws into a copy of the person's draft, only the chosen cut and its pose.
  const held = poses.finish?.kind === 'poses' ? poses.finish.poses.held.frameId : ''
  const cuts = await prepare('06-poses', seen, { kind: 'redo', redo: { kind: 'cuts', reason: '칼끝이 짧음', frameIds: [held] } })
  expect(cuts).toMatchObject({ aiDraft: { from: 'draft' }, scope: { cells: true, finish: { kind: 'poses', poses: ['held'] } }, editableCuts: [held] })
  const again = await prepareKindStageCli(cuts, await tempDir())
  expect(again).toMatchObject({ direct: true, prompt: expect.stringContaining('칼끝이 짧음') })
  expect(again?.prompt).not.toContain('out/cut-2.png')
})

describe.skipIf(!pythonPath)('M6a Python과 효과 시트', () => {
  it('확정한 아이콘을 앱에서 돌려 네 자세와 점을 만들고 외곽선 빈 곳을 알립니다', async () => {
    const { root } = await tempLibrary()
    const { asset: holder } = await createCharacter(root, { name: '손', request: '막대를 드는 캐릭터', gameId: null })
    const { asset } = await createKindAsset({ root, name: '막대', request: '손에 드는 막대', gameId: null,
      settings: { kind: 'item', item: { size: 16, held: true, madeFor: holder.meta.assetId } } })
    const source = blankImage(16, 16)
    for (let x = 2; x <= 12; x++) setPixel(source, x, 8, DARK)
    for (let x = 5; x <= 10; x++) setPixel(source, x, 7, RED)
    const blob = await asset.blobs.put(encodePng(source), 'png')
    const base = pixelDocument(16, 16, [DARK, RED], blob)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(base, 'human')
    const pin = versionRef(asset, await touch.commitVersion('human'))
    const item = new StageStore<PixelDocument>(asset, '05-item')
    await item.createDraft({ ...base, finish: { kind: 'item', grip: { x: 3, y: 8 } } }, 'human',
      { inputs: [pin], startedFrom: pin })
    const itemRef = versionRef(asset, await item.commitVersion('human'))
    const target = { root, assetId: asset.meta.assetId, stageId: '06-poses' }
    const prepared = await prepareStageRun({ worker, target, task: { kind: 'stage' }, seenDraftHash: null })
    expect(prepared.worker.type).toBe('app')
    const result = await runPixelStage(prepared, await tempDir(), { pythonPath })
    const { document, checks } = result
    expect(checks.filter(({ ok, level }) => !ok && level === 'block')).toEqual([])
    expect(checks).toEqual(expect.arrayContaining([expect.objectContaining({ id: expect.stringMatching(/\.outlineGaps$/), ok: false,
      level: 'notice' })]))
    if (document.finish?.kind !== 'poses') throw new Error('자세가 필요합니다.')
    for (const pose of WEAPON_POSES) {
      const { frameId, grip, tip } = document.finish.poses[pose]
      if (!grip || !tip) throw new Error('잡는 점과 끝점이 필요합니다.')
      const frame = decodePng(await framePng(asset, document, frameId))
      expect(pixelAt(frame, grip.x, grip.y)).toBe(DARK)
      expect(pixelAt(frame, tip.x, tip.y)).toBe(DARK)
      const colors = new Set(Array.from({ length: 256 }, (_, i) => pixelAt(frame, i % 16, Math.floor(i / 16))))
      expect(colors).toEqual(new Set([null, RED, DARK]))
    }
    const store = new StageStore<PixelDocument>(asset, '06-poses')
    await acceptPixelStage(prepared, result, 'calculated-poses')
    expect(await store.readDraft()).toMatchObject({ document, origin: { inputs: [itemRef], startedFrom: itemRef } })
    // The workspace draws the four cuts and measures the points against the icon: its grip at 3,8, its far end at 12,8.
    const { kindPanel } = await openStage(target)
    expect(kindPanel?.poseCuts?.map(({ id }) => id)).toEqual(document.frames.map(({ id }) => id))
    expect(kindPanel?.iconLength).toBe(9)
    const seenDraftHash = documentHash(document)
    const restart = { kind: 'redo', redo: { kind: 'restart', reason: null } } as const
    const native = await prepareStageRun({ worker, target, task: restart, seenDraftHash })
    expect(native.worker.type).toBe('app')
    const ai = await prepareStageRun({ worker, target, task: { ...restart, drawPoses: true }, seenDraftHash })
    expect(ai.worker.type).toBe('cli')
    expect(await prepareKindStageCli(ai, await tempDir())).toMatchObject({ direct: true, write: true })
  })

  it('잡는 점과 기준점이 이미 있어도 이번 실행에서 finish_set으로 제출해야 합니다', async () => {
    const { root } = await tempLibrary()
    const { asset } = await createKindAsset({ root, name: '칼', request: '짧은 칼', gameId: null,
      settings: { kind: 'item', item: { size: 16, held: true, madeFor: null } } })
    const image = await asset.blobs.put(line([3, 8], [11, 8]), 'png')
    const base = pixelDocument(16, 16, [DARK], image)
    const touch = new StageStore<PixelDocument>(asset, '04-touch')
    await touch.createDraft(base, 'human')
    const pin = versionRef(asset, await touch.commitVersion('human'))
    const finish: Extract<KindFinish, { kind: 'item' }> = {
      kind: 'item', grip: { x: 3, y: 8 }, anchor: { x: 8, y: 16 }, hold: { hand: 'left', layer: 'back' }
    }
    const target = { root, assetId: asset.meta.assetId, stageId: '05-item' }
    const stage = new StageStore<PixelDocument>(asset, target.stageId)
    const { document } = await stage.createDraft({ ...base, finish }, 'human', { inputs: [pin], startedFrom: pin })
    const baseHash = documentHash(document)
    const prepared = await prepareStageRun({ target, task: { kind: 'redo', redo: { kind: 'reason', reason: '점 다시 확인' } },
      worker, seenDraftHash: baseHash }, { pythonPath, resourceRoot })
    const dir = await tempDir()
    const runId = 'grip-recheck'
    const stageId = target.stageId
    await createAiDraft(asset, stageId, runId, document)
    const complete = (id: string) => completeKindStageCli(prepared, dir, () => {}, id)
    const missing = { reason: '값 없음', message: expect.stringContaining('잡는 점, 기준점') }
    await expect(complete(runId)).rejects.toMatchObject(missing)

    const keys = new KeyRing()
    const key = keys.issue({ runId, libraryRoot: root, assets: [target.assetId], stageId, aiDraft: `${stageId}/ai/${runId}`,
      permission: 'edit', scope: { cells: false, finish: { kind: 'grip' } } })
    const ctx = { key, isLive: () => keys.isLive(key.token) }
    const submit = (after: typeof finish) => callTool(ctx, 'finish_set', { before: finish, after, baseHash, reason: '점 확인' })
    await expect(submit({ ...finish, anchor: { x: 8, y: 17 } })).rejects.toThrow('기준점')
    await expect(complete(runId)).rejects.toMatchObject(missing)
    await expect(submit({ ...finish, hold: { hand: 'right' } })).rejects.toThrow()
    const { kind, grip, anchor } = finish
    await expect(submit({ kind, grip, anchor })).resolves.toMatchObject({ text: expect.stringContaining('이미 같습니다') })
    expect(await openAiDraft(asset, stageId, runId).readDraft()).toMatchObject({ document: { finish }, history: { done: [] } })
    await expect(complete(runId)).resolves.toBeNull()

    const nextRun = 'grip-again'
    await createAiDraft(asset, stageId, nextRun, document)
    await expect(complete(nextRun)).rejects.toMatchObject(missing)
  })

  it('아이콘의 잡는 점을 검사하고 네 자세를 변환·검사하며 외곽선 제안을 따로 돌려줍니다', async () => {
    const dir = await tempDir()
    const sourceHash = 'icon-hash'
    const run = (mode: KindPyRequest['mode'], args: KindPyRequest['args'], pictures: Record<string, Uint8Array>) =>
      runKindPython(dir, { mode, sourceHash, spec: iconSpec, args }, pictures, { pythonPath, resourceRoot })
    const icon = line([3, 8], [11, 8])
    const item = await run('item', { grip: [3, 8] }, { 'picture.png': icon })
    expect(item.result).toMatchObject({ sourceHash, ok: true, item: { size: 16, grip: [3, 8] } })
    expect(item.pictures.has('review/grip.png')).toBe(true)
    const invalid = await run('item', { grip: [0, 0] }, { 'picture.png': icon })
    expect(invalid.result.ok).toBe(false)
    expect(invalid.checks.find(({ id }) => id === 'grip')).toMatchObject({ ok: false, level: 'block', amount: '(0, 0) · 투명한 칸 위' })
    expect(item.checks.find(({ id }) => id === 'grip')?.amount).toBe('(3, 8)')
    const long = await run('item', { grip: [1, 1], madeFor: true }, { 'picture.png': line([1, 1], [14, 14]) })
    expect(long.result.ok).toBe(false)
    expect(long.checks).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'poseLength', ok: false, level: 'block' }),
      expect.objectContaining({ id: 'weaponScale', ok: false, level: 'notice' })
    ]))

    const points: NonNullable<KindPyRequest['args']['points']> = {
      held: { grip: [4, 3], tip: [11, 7] },
      raised: { grip: [9, 11], tip: [6, 3] },
      swing_a: { grip: [3, 9], tip: [11, 6] },
      swing_b: { grip: [5, 4], tip: [8, 12] }
    }
    const iconGrip: Point = [3, 8]
    const frames = Object.fromEntries(WEAPON_POSES.map((pose) => [`frames/${pose}.png`, line(points[pose].grip, points[pose].tip)]))
    const prepared = await run('poses-prepare', { iconGrip, poses: ['held'] }, { 'icon.png': icon, 'sources/held.png': frames['frames/held.png'] })
    expect(prepared.result).toMatchObject({ ok: true, frames: { held: 'frames/held.png' } })
    expect(decodePng(prepared.pictures.get('frames/held.png')!)).toMatchObject({ width: 16, height: 16 })

    const checked = await run('poses-check', { iconGrip, points }, { 'icon.png': icon, ...frames })
    expect(checked.checks.filter(({ ok, level }) => !ok && level === 'block')).toEqual([])
    expect(checked.result.item?.poseSet?.poses.raised).toEqual({ cell: 1, ...points.raised, angle: 110 })
    expect(checked.pictures.has('review/icon-grid.png')).toBe(true)
    const grid = decodePng(checked.pictures.get('review/held-grid.png')!)
    expect(pixelAt(grid, 24 + 11 * 12 + 6, 24 + 7 * 12 + 6)).toBe('#ffe15e')
    const backwards = await run('poses-check', { iconGrip, points: { ...points, held: { grip: points.held.tip, tip: points.held.grip } } }, { 'icon.png': icon, ...frames })
    expect(backwards.checks.find(({ id }) => id === 'held.angle')).toMatchObject({ ok: false, level: 'block' })
    const outline = await run('poses-outline', { iconGrip, poses: ['held'] }, { 'icon.png': icon, ...frames })
    expect(outline.checks.map(({ id }) => id)).toEqual(['held.outline'])
    expect(outline.pictures.has('review/held-outline-4x.png')).toBe(true)
  })

  it('02는 가로로 긴 소품의 점을 걷어 바닥에 붙이고 16칸 아이템은 48칸 가운데에 그대로 놓습니다', async () => {
    const dir = await tempDir()
    async function fit(image: ReturnType<typeof blankImage>, width: number, height: number, mode: 'floor' | 'object') {
      await writeFile(join(dir, 'input.png'), encodePng(image))
      await writeFile(join(dir, 'input.json'), JSON.stringify({
        width, height, characterHeight: height - (mode === 'floor' ? 1 : 2), palette: [DARK, RED],
        maxColors: 12, stageId: '02-pixel', fromDesign: true, fit: mode
      }))
      await promisify(execFile)(pythonPath!, ['-B', join(resourceRoot, 'python/stage.py'), dir])
      const { checks } = JSON.parse(await readFile(join(dir, 'checks.json'), 'utf8'))
      expect(checks).not.toContainEqual(expect.objectContaining({ id: 'density' }))
      return decodePng(await readFile(join(dir, 'result.png')))
    }
    const wide = blankImage(128, 72)
    for (let y = 19; y < 45; y++) for (let x = 11; x < 110; x++) setPixel(wide, x, y, DARK)
    setPixel(wide, 0, 0, RED)
    setPixel(wide, 127, 71, RED)
    const prop = await fit(wide, 32, 32, 'floor')
    expect(pixelAt(prop, 16, 31)).toBe(DARK)
    const floor = Array.from({ length: prop.width }, (_, x) => pixelAt(prop, x, 31))
    const left = floor.indexOf(DARK)
    const right = floor.lastIndexOf(DARK)
    expect(floor.slice(left, right + 1)).toEqual(Array(right - left + 1).fill(DARK))
    expect(right - left + 1).toBeGreaterThanOrEqual(20)
    expect(left).toBeGreaterThanOrEqual(1)
    expect(right).toBeLessThanOrEqual(30)
    expect(Math.abs(left + right - 31)).toBeLessThanOrEqual(1)
    expect(prop.data.slice(0, prop.width * 4).some(Boolean)).toBe(false)

    const small = blankImage(20, 20)
    for (let y = 2; y < 18; y++) for (let x = 2; x < 18; x++) setPixel(small, x, y, DARK)
    const item = await fit(small, 48, 48, 'object')
    expect(pixelAt(item, 16, 16)).toBe(DARK)
    expect(pixelAt(item, 31, 31)).toBe(DARK)
    expect(pixelAt(item, 15, 16)).toBeNull()
    expect(pixelAt(item, 32, 31)).toBeNull()
  })

  it('02는 작은 소품을 키우지 않고 바닥에 놓으며 05는 기본 영역과 제안 영역을 구별합니다', async () => {
    const dir = await tempDir()
    const image = blankImage(12, 12)
    for (let y = 2; y < 6; y++) for (let x = 3; x < 9; x++) setPixel(image, x, y, DARK)
    await writeFile(join(dir, 'input.png'), encodePng(image))
    await writeFile(join(dir, 'input.json'), JSON.stringify({
      width: 32, height: 32, characterHeight: 31, palette: [DARK], maxColors: 12, stageId: '02-pixel', fromDesign: true, fit: 'floor'
    }))
    await promisify(execFile)(pythonPath!, ['-B', join(resourceRoot, 'python/stage.py'), dir])
    const output = await readFile(join(dir, 'result.png'))
    const floor = decodePng(output)
    expect(pixelAt(floor, 13, 28)).toBe(DARK)
    expect(pixelAt(floor, 18, 31)).toBe(DARK)
    expect(pixelAt(floor, 19, 31)).toBeNull()
    expect(pixelAt(floor, 13, 27)).toBeNull()

    const result = await runKindPython(dir, {
      mode: 'prop', sourceHash: 'prop-hash', args: {},
      spec: { kind: 'prop', char: 'prop', prop: { footprint: [2, 1], tileSize: 16, heightAllowance: 1, view: 'side',
        light: { color: 'warm', range: 'medium' } }, criteria }
    }, { 'picture.png': output }, { pythonPath, resourceRoot })
    expect(result.checks.filter(({ level, ok }) => level === 'block' && !ok)).toEqual([])
    expect(result.result.prop).toMatchObject({ anchor: [16, 32], collision: { x: 0, y: 16, width: 32, height: 16 }, light: { radius: 96 } })
    expect(result.result.suggestedCollision).toEqual({ x: 13, y: 29, width: 6, height: 3 })

    const off = await runKindPython(await tempDir(), {
      mode: 'prop', sourceHash: 'prop-hash', args: { light: null },
      spec: { kind: 'prop', char: 'prop', prop: { footprint: [2, 1], tileSize: 16, heightAllowance: 1, view: 'side',
        light: { color: 'warm', range: 'medium' } }, criteria }
    }, { 'picture.png': output }, { pythonPath, resourceRoot })
    expect(off.result.prop).not.toHaveProperty('light')
    expect(off.checks.some(({ id }) => id === 'light')).toBe(false)

    // The same prop lifted 2px off the floor: 05 finishing blocks it on floor contact.
    const floating = blankImage(floor.width, floor.height)
    for (let y = 2; y < floor.height; y++) for (let x = 0; x < floor.width; x++) {
      const color = pixelAt(floor, x, y)
      if (color) setPixel(floating, x, y - 2, color)
    }
    const lifted = await runKindPython(await tempDir(), {
      mode: 'prop', sourceHash: 'prop-floating', args: {},
      spec: { kind: 'prop', char: 'prop', prop: { footprint: [2, 1], tileSize: 16, heightAllowance: 1, view: 'side' }, criteria }
    }, { 'picture.png': encodePng(floating) }, { pythonPath, resourceRoot })
    expect(lifted.checks.filter(({ level, ok }) => level === 'block' && !ok).map(({ id }) => id)).toEqual(['floor'])
  })

  it('마무리 도구의 잘못된 입력은 Python 오류 전문 없이 실패로 돌아옵니다', async () => {
    await expect(runKindPython(await tempDir(), {
      mode: 'prop', sourceHash: 'prop-hash', args: {},
      spec: { kind: 'prop', char: 'prop', prop: {
        footprint: 2 as unknown as [number, number], tileSize: 16, heightAllowance: 1, view: 'side'
      }, criteria }
    }, { 'picture.png': line([4, 8], [11, 8]) }, { pythonPath, resourceRoot }))
      .rejects.toThrow(/^마무리 도구가 실행을 끝내지 못했습니다\.[^\n]*다시 실행해 주세요\.$/)
  })

  it('02의 첫 효과 컷을 유지하고 나머지 컷을 격자에 바로 그려 보냅니다', async () => {
    const lib = await tempLibrary()
    const dir = await tempDir()
    const { asset } = await createKindAsset({ root: lib.root, name: '불꽃', request: '사라지는 불꽃', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 3, durationMs: 80, loop: true } } })
    const base = pixelDocument(16, 16, [DARK, RED])
    const [layer] = base.layers
    if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
    const reference = decodePng(line([4, 8], [12, 8]))
    layer.cels[base.frames[0].id] = { image: await asset.blobs.put(encodePng(reference), 'png'), x: 0, y: 0, z: 0 }
    const stage = new StageStore<PixelDocument>(asset, '02-pixel')
    await stage.createDraft(base, 'human', { inputs: [], startedFrom: null })
    const version = await stage.commitVersion('human')
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: '04-frames' }
    const prepared = await prepareStageRun({ target, task: { kind: 'stage' }, worker, seenDraftHash: null }, { pythonPath, resourceRoot })
    expect(prepared.scope).toEqual({ cells: true, finish: null })
    const cli = await prepareKindStageCli(prepared, dir)
    if (!cli || !('followUp' in cli)) throw new Error('바로 그리는 요청이 아님')
    expect(cli).toMatchObject({ direct: true, write: true, images: [join(dir, 'base-big.png')] })
    expect(cli.prompt).toContain('전체 3컷, 240ms입니다. 끊기지 않고 되풀이됩니다.')
    expect(cli.prompt).toContain('- out/cut-1.png · 2번 컷(80ms부터 80ms 동안): 한계 x 1~14, y 1~14')
    expect(cli.prompt).not.toContain('바닥 줄 14')
    for (const name of ['pose-1.png', 'pose-2.png']) expect(decodePng(await readFile(join(dir, name)))).toMatchObject({ width: 128, height: 128 })
    await expect(completeKindStageCli(prepared, dir, () => {})).rejects.toThrow('그린 컷을 받지 못했습니다')
    await mkdir(join(dir, 'out'))
    const drawn = blankImage(16, 16)
    for (let x = 5; x < 16; x++) setPixel(drawn, x, 8, DARK)
    await writeFile(join(dir, 'out/cut-1.png'), encodePng(drawn))
    await writeFile(join(dir, 'out/cut-2.png'), encodePng(blankImage(16, 16)))
    expect(await cli.followUp()).toContain('1컷: 그릴 영역을 넘음 · 오른쪽 1칸\n2컷: 빈 그림')
    setPixel(drawn, 15, 8, null)
    await writeFile(join(dir, 'out/cut-1.png'), encodePng(drawn))
    const notes: string[] = []
    const document = await completeKindStageCli(prepared, dir, () => {}, undefined, (note) => notes.push(note))
    expect(notes).toEqual(['3번 컷(160ms부터 80ms 동안) · 빈 그림. 확정하기 전에 봐 주세요.', '3번 컷이 비었습니다.'])
    expect(document?.frames.map(({ durationMs }) => durationMs)).toEqual([80, 80, 80])
    expect(document?.layers[0]).toMatchObject({ cels: { [base.frames[0].id]: layer.cels[base.frames[0].id] } })
    if (!document) throw new Error('완성한 효과 문서가 필요합니다.')
    const frames = new StageStore<PixelDocument>(asset, '04-frames')
    const input = versionRef(asset, version)
    await frames.replaceDraft(document, 'human', { inputs: [input], startedFrom: input }, await frames.readDraft())
    const redo = await prepareStageRun({
      target, worker, seenDraftHash: documentHash((await frames.readDraft()).document),
      task: { kind: 'redo', redo: { kind: 'reason', reason: '조금 더 빨리 사라지게' } }
    }, { pythonPath, resourceRoot })
    expect(redo).toMatchObject({
      aiDraft: { from: 'draft' }, scope: { cells: true, finish: null }, editableCuts: document.frames.slice(1).map(({ id }) => id)
    })
    const finish = { kind: 'effect', anchor: { x: 8, y: 8 }, loop: true } as const
    document.finish = finish
    const bundle = await kindExporter(asset)!(asset, { ...version, document })
    expect(bundle.assetJson.palette).toEqual({ file: null, colors: [DARK, RED] })
    const exportedSheet = decodePng(bundle.files.find(({ path }) => path === 'sheet.png')!.bytes)
    expect([exportedSheet.width, exportedSheet.height]).toEqual([48, 16])
    expect(pixelAt(exportedSheet, 4, 8)).toBe(DARK)
    expect(pixelAt(exportedSheet, 21, 8)).toBe(DARK)
    expect(pixelAt(exportedSheet, 36, 8)).toBeNull()
    expect(JSON.parse(Buffer.from(bundle.files.find(({ path }) => path === 'effect.json')!.bytes).toString()).sheet)
      .toMatchObject({ frameCount: 3, frameWidth: 16, frameHeight: 16, durations: [80, 80, 80], loop: true, anchor: { x: 8, y: 8 } })

    reference.data[(8 * 16 + 4) * 4 + 3] = 128
    const edited = document.layers[0]
    if (edited.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
    edited.cels[document.frames[0].id].image = await asset.blobs.put(encodePng(reference), 'png')
    const checks = await checkEffect(document, { blobs: asset.blobs }, finish)
    expect(checks.find(({ id }) => id.startsWith('effect.alpha.'))).toMatchObject({ ok: false, cells: [{ x: 4, y: 8 }] })
  })
})

describe.skipIf(!pythonPath)('06 정한 컷만 다시', () => {
  it('그린 자세의 칸과 빈 점만 받고, 실행 중 사람이 옮긴 다른 자세의 점은 지킵니다', async () => {
    const { root } = await tempLibrary()
    const { asset: holder } = await createCharacter(root, { name: '기사', request: '칼을 드는 기사', gameId: null })
    const { asset } = await createKindAsset({ root, name: '칼', request: '짧은 칼', gameId: null,
      settings: { kind: 'item', item: { size: 16, held: true, madeFor: holder.meta.assetId } } })
    const picture = async (grip: Point, tip: Point) => ({ image: await asset.blobs.put(line(grip, tip), 'png'), x: 0, y: 0, z: 0 })
    const icon = pixelDocument(16, 16, [DARK])
    const [iconLayer] = icon.layers
    if (iconLayer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
    iconLayer.cels[icon.frames[0].id] = await picture([3, 8], [11, 8])
    icon.finish = { kind: 'item', grip: { x: 3, y: 8 } }
    const item = new StageStore<PixelDocument>(asset, '05-item')
    await item.createDraft(icon, 'human', { inputs: [], startedFrom: null })
    const itemRef = versionRef(asset, await item.commitVersion('human'))

    const doc = pixelDocument(16, 16, [DARK])
    doc.frames = ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, durationMs: 100 }))
    const [layer] = doc.layers
    if (layer.kind !== 'pixel') throw new Error('픽셀 레이어가 필요합니다.')
    for (const id of ['p1', 'p2', 'p3', 'p4']) layer.cels[id] = await picture([4, 3], [11, 7])
    const cell = (frameId: string) => ({ frameId, grip: { x: 4, y: 3 }, tip: { x: 11, y: 7 } })
    doc.finish = { kind: 'poses', poses: { held: cell('p1'), raised: cell('p2'), swing_a: cell('p3'), swing_b: cell('p4') } }
    const store = new StageStore<PixelDocument>(asset, '06-poses')
    await store.createDraft(doc, 'human', { inputs: [itemRef], startedFrom: itemRef })
    const seen = documentHash((await store.readDraft()).document)
    const prepared = await prepareStageRun({
      worker, target: { root, assetId: asset.meta.assetId, stageId: '06-poses' }, seenDraftHash: seen,
      task: { kind: 'redo', redo: { kind: 'cuts', reason: '칼끝이 짧음', frameIds: ['p1'] } }
    }, { pythonPath, resourceRoot })
    const runId = 'r-cuts'
    await createAiDraft(asset, '06-poses', runId, (await store.readDraft()).document)
    const dir = await tempDir()
    const run = await prepareKindStageCli(prepared, dir)
    if (!run || !('followUp' in run)) throw new Error('고쳐 그리기가 필요합니다.')
    // W174: a pose where the app asked for it keeps its two points; one drawn the other way is sent back and left unmarked.
    const [grip, tip] = [...run.prompt.matchAll(/(?:잡는 점|끝) \((\d+), (\d+)\)/g)].map(([, x, y]): Point => [Number(x), Number(y)])
    await mkdir(join(dir, 'out'), { recursive: true })
    await writeFile(join(dir, 'out', 'cut-1.png'), line(grip, tip))
    expect(await run.followUp()).toBeNull()
    const right = await completeKindStageCli(prepared, dir, () => {}, runId)
    expect(right?.finish).toMatchObject({ poses: { held: { frameId: 'p1', grip: { x: grip[0], y: grip[1] }, tip: { x: tip[0], y: tip[1] } }, raised: cell('p2') } })
    await writeFile(join(dir, 'out', 'cut-1.png'), line([3, 12], [12, 3]))
    expect(await run.followUp()).toMatch(/잡는 점 .*비어 있음|끝이 .*닿지 않음/)

    // Meanwhile the person moves another pose's points.
    const raised = { ...cell('p2'), grip: { x: 5, y: 3 } }
    const now = (await store.readDraft()).document
    if (now.finish?.kind !== 'poses') throw new Error('자세가 필요합니다.')
    const mine = (await store.saveEdit({ author: 'human', baseHash: seen, changes: [finishEdit(now, { ...now.finish, poses: { ...now.finish.poses, raised } })] }))!.document

    const drawn = await completeKindStageCli(prepared, dir, () => {}, runId)
    if (!drawn) throw new Error('그린 문서가 필요합니다.')
    const ai = openAiDraft(asset, '06-poses', runId)
    await ai.replaceDraft(drawn, `run:${runId}`, { inputs: [], startedFrom: null, runId }, await ai.readDraft())
    const base = await readAiBase(asset, '06-poses', runId)
    const ctx = { blobs: asset.blobs }
    const compared = await compareRun(base, drawn, mine, ctx)
    expect(compared.finish).toMatchObject({ text: '자세 1개의 점을 비움(앞으로 내린 채 듦)', takeable: true })
    expect(new Set(compared.aiCells.map(({ frameId }) => frameId))).toEqual(new Set(['p1']))
    const taken = await takeRun({ stage: store, base, ai: drawn, ctx, runId, draftHash: documentHash(mine), picks: [], reason: '받아들임' })
    expect(taken).toMatchObject({ finish: true })
    const after = (await store.readDraft()).document
    expect(after.finish).toMatchObject({ kind: 'poses', poses: { held: { frameId: 'p1', grip: null, tip: null }, raised, swing_a: cell('p3') } })
    const [kept] = after.layers
    expect(kept.kind === 'pixel' && kept.cels.p2).toEqual(layer.cels.p2)
  })
})
