import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it, vi } from 'vitest'
import { completeKindStageCli, prepareKindStageCli } from '../../src/core/kinds/draw'
import { checkEffect } from '../../src/core/kinds/effectChecks'
import { kindExporter } from '../../src/core/kinds/export'
import type { KindPyRequest, KindPySpec } from '../../src/core/kinds/folder'
import { prepareKindPython, runKindPython } from '../../src/core/kinds/run'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { createCharacter } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { prepareStageRun } from '../../src/core/stages/runs'
import { versionRef } from '../../src/core/stages/state'
import { WEAPON_POSES } from '../../src/shared/kinds'
import type { RunStartRequest } from '../../src/shared/runs'
import { DARK, RED, tempDir, tempLibrary } from './helpers'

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
  const { asset: holder } = await createCharacter(root, { name: '기사', request: '칼을 드는 기사', gameId: null })
  const { asset } = await createKindAsset({ root, name: '칼', request: '짧은 칼', gameId: null,
    settings: { kind: 'item', item: { size: 32, held: true, madeFor: holder.meta.assetId } } })
  const prepare = (stageId: string, seenDraftHash: string | null = null, task: RunStartRequest['task'] = { kind: 'stage' }) =>
    prepareStageRun({ worker, target: { root, assetId: asset.meta.assetId, stageId }, task, seenDraftHash })
  const painted: RunStartRequest['task'] = { kind: 'redo', redo: { kind: 'painted', reason: '칼날을 늘려 주세요', cells: [{ x: 1, y: 1 }] } }
  await expect(prepare('05-item', null, painted))
    .rejects.toThrow('그림은 04 손질에서 고쳐 주세요')
  await expect(prepare('06-poses', null, painted))
    .rejects.toThrow('「정한 컷만 다시」나 「처음부터 다시」')
  await expect(prepare('06-poses', null, { kind: 'redo', redo: { kind: 'reason', reason: '칼날을 늘려 주세요' } }))
    .rejects.toThrow('「정한 컷만 다시」나 「처음부터 다시」')

  const base = pixelDocument(32, 32, [DARK])
  const touch = new StageStore<PixelDocument>(asset, '04-touch')
  await touch.createDraft(base, 'human', { inputs: [], startedFrom: null })
  const touchRef = versionRef(asset, await touch.commitVersion('human'))
  const item = new StageStore<PixelDocument>(asset, '05-item')
  await item.createDraft(base, 'human', { inputs: [touchRef], startedFrom: touchRef })
  const grip = await prepare('05-item', documentHash((await item.readDraft()).document))
  expect(grip).toMatchObject({ aiDraft: { from: 'draft' }, scope: { cells: false, finish: { kind: 'grip' } } })
  const python = await prepareKindPython(grip, { ...base, finish: { kind: 'item', grip: { x: 1, y: 1 } } }, 'item')
  expect(python.request.args).toMatchObject({ madeFor: true })
  expect(python.pictures['character.png']).toBeUndefined()
  const itemRef = versionRef(asset, await item.commitVersion('human'))
  const drawing = await prepare('06-poses')
  expect(drawing).toMatchObject({ aiDraft: { from: 'document' }, scope: { cells: true, finish: null } })
  expect(await prepareKindStageCli(drawing, await tempDir())).toMatchObject({ write: true, images: expect.any(Array) })
  if (drawing.aiDraft?.from !== 'document') throw new Error('자세를 그릴 문서가 필요합니다.')
  const poses = drawing.aiDraft.document
  const store = new StageStore<PixelDocument>(asset, '06-poses')
  await store.createDraft(poses, 'human', { inputs: [itemRef], startedFrom: itemRef })
  // M6a core owns reading finish from disk. Supply that field while checking the runner's scope.
  const readDraft = StageStore.prototype.readDraft
  const mocked = vi.spyOn(StageStore.prototype, 'readDraft').mockImplementation(async function (this: StageStore<PixelDocument>) {
    const draft = await readDraft.call(this)
    return this.dir === store.dir ? { ...draft, document: { ...draft.document, finish: poses.finish } } : draft
  })
  try {
    const points = await prepare('06-poses', documentHash((await store.readDraft()).document))
    expect(points).toMatchObject({ aiDraft: { from: 'draft' }, scope: { cells: false, finish: { kind: 'poses', poses: [...WEAPON_POSES] } } })
  } finally {
    mocked.mockRestore()
  }
})

describe.skipIf(!pythonPath)('M6a Python과 효과 시트', () => {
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
    expect(invalid.checks.find(({ id }) => id === 'grip')).toMatchObject({ ok: false, level: 'block' })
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
      spec: { kind: 'prop', char: 'prop', prop: { footprint: [2, 1], tileSize: 16, heightAllowance: 1, shadow: false, view: 'side',
        light: { color: 'warm', range: 'medium' } }, criteria }
    }, { 'picture.png': output }, { pythonPath, resourceRoot })
    expect(result.checks.filter(({ level, ok }) => level === 'block' && !ok)).toEqual([])
    expect(result.result.prop).toMatchObject({ anchor: [16, 32], collision: { x: 0, y: 16, width: 32, height: 16 }, light: { radius: 96 } })
    expect(result.result.suggestedCollision).toEqual({ x: 13, y: 29, width: 6, height: 3 })
  })

  it('마무리 도구의 잘못된 입력은 Python 오류 전문 없이 실패로 돌아옵니다', async () => {
    await expect(runKindPython(await tempDir(), {
      mode: 'prop', sourceHash: 'prop-hash', args: {},
      spec: { kind: 'prop', char: 'prop', prop: {
        footprint: 2 as unknown as [number, number], tileSize: 16, heightAllowance: 1, shadow: false, view: 'side'
      }, criteria }
    }, { 'picture.png': line([4, 8], [11, 8]) }, { pythonPath, resourceRoot }))
      .rejects.toThrow(/^마무리 도구가 실행을 끝내지 못했습니다\.[^\n]*다시 실행해 주세요\.$/)
  })

  it('02의 첫 효과 컷을 유지하고 나머지 컷을 시트에서 읽고 보냅니다', async () => {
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
    expect((await prepareKindStageCli(prepared, dir))?.images).toHaveLength(2)
    const candidate = join(dir, 'out', 'candidate-1.png')
    await writeFile(candidate, encodePng(blankImage(16, 8)))
    await expect(completeKindStageCli(prepared, dir, () => {})).rejects.toThrow('시트 한 칸이 프레임보다 작습니다.')
    const sheet = blankImage(64, 32)
    for (let y = 16; y < 18; y++) for (let x = 10; x < 24; x++) setPixel(sheet, x, y, DARK)
    await writeFile(candidate, encodePng(sheet))
    const notes: string[] = []
    const document = await completeKindStageCli(prepared, dir, () => {}, undefined, (note) => notes.push(note))
    expect(notes).toEqual(['3번 컷이 비었습니다.'])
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
