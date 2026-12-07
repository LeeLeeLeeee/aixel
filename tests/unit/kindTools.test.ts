import { execFile } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { describe, expect, it } from 'vitest'
import { completeKindStageCli, prepareKindStageCli } from '../../src/core/kinds/draw'
import { checkEffect } from '../../src/core/kinds/effectChecks'
import { kindExporter } from '../../src/core/kinds/export'
import type { KindPyRequest, KindPySpec } from '../../src/core/kinds/folder'
import { runKindPython } from '../../src/core/kinds/run'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { blankImage, decodePng, encodePng, paste, pixelAt, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { prepareStageRun } from '../../src/core/stages/runs'
import { WEAPON_POSES } from '../../src/shared/kinds'
import { DARK, RED, tempDir, tempLibrary } from './helpers'

const pythonPath = process.env.AIXEL_TEST_PYTHON
const resourceRoot = process.cwd()
const criteria: KindPySpec['criteria'] = { palette: { colors: [DARK] }, outline: 'darkest' }
const iconSpec: KindPySpec = { kind: 'item', char: 'item', item: { size: 16, held: true }, criteria }
type Point = [number, number]

function line(grip: Point, tip: Point) {
  const image = blankImage(16, 16)
  for (let i = 0; i <= 8; i++) {
    const x = Math.round(grip[0] + (tip[0] - grip[0]) * i / 8)
    const y = Math.round(grip[1] + (tip[1] - grip[1]) * i / 8)
    setPixel(image, x, y, DARK)
  }
  return encodePng(image)
}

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
    const prepared = await prepareStageRun({
      target: { root: lib.root, assetId: asset.meta.assetId, stageId: '04-frames' },
      task: { kind: 'stage' }, worker: { type: 'cli', choice: { tool: 'codex', account: null, model: null, effort: null } }, seenDraftHash: null
    }, { pythonPath, resourceRoot })
    expect((await prepareKindStageCli(prepared, dir))?.images).toHaveLength(2)
    const sheet = blankImage(32, 16)
    paste(sheet, decodePng(line([5, 8], [11, 8])), 0, 0)
    paste(sheet, decodePng(line([6, 8], [10, 8])), 16, 0)
    await writeFile(join(dir, 'out', 'candidate-1.png'), encodePng(sheet))
    const document = await completeKindStageCli(prepared, dir, () => {})
    expect(document?.frames.map(({ durationMs }) => durationMs)).toEqual([80, 80, 80])
    expect(document?.layers[0]).toMatchObject({ cels: { [base.frames[0].id]: layer.cels[base.frames[0].id] } })
    if (!document) throw new Error('완성한 효과 문서가 필요합니다.')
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
