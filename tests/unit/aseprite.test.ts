import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importAseprite } from '../../src/core/importAseprite'
import { listAssetIds } from '../../src/core/library'
import { parseAseprite } from '../../src/core/methods/pixel/aseprite'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { exportPixelPng } from '../../src/core/methods/pixel/exportPng'
import { decodePng, pixelAt } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { RED, tempDir, tempLibrary } from './helpers'

const fixture = join(__dirname, '../fixtures/m1-pixel.aseprite')

describe('Aseprite import and PNG export', () => {
  it('retains durations, ranges, positions, z order and per-frame indexed colors', async () => {
    const lib = await tempLibrary()
    const result = await importAseprite(lib, fixture, { name: '시험' })
    expect(result).toMatchObject({ frames: 2, layers: 2 })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, result.assetId), '04-touch')
    const draft = await stage.readDraft()
    expect(draft.document.frames).toEqual([{ id: 'f1', durationMs: 40 }, { id: 'f2', durationMs: 125 }])
    expect(draft.document.tags).toEqual([{ name: 'walk', from: 'f1', to: 'f2', direction: 'ping-pong-reverse', repeat: 2 }])
    expect(draft.document.palette).toEqual([RED, '#0000ff', '#00ff00'])
    const [body, fx] = draft.document.layers
    if (body.kind !== 'pixel' || fx.kind !== 'fx') throw new Error('unexpected layer kinds')
    expect(body.cels.f1.image).toEqual(body.cels.f2.image)
    expect(fx.cels.f1.z).toBe(-1)
    expect(fx.cels.f2).toMatchObject({ x: 2, y: 0, z: 0 })
    expect(await stage.latestVersion()).toBeNull()

    const out = await tempDir()
    expect(await exportPixelPng(lib, result.assetId, join(out, 'frames'), { mode: 'frames' })).toBe(2)
    expect(await readdir(join(out, 'frames'))).toEqual(['frame-0001.png', 'frame-0002.png'])
    const first = decodePng(await readFile(join(out, 'frames/frame-0001.png')))
    const second = decodePng(await readFile(join(out, 'frames/frame-0002.png')))
    expect(pixelAt(first, 1, 1)).toBe(RED)
    expect(pixelAt(second, 0, 1)).toBe(RED)
    expect(pixelAt(second, 2, 0)).toBe('#00ff00')
    expect(pixelAt(second, 1, 1)).toBeNull()

    expect(await exportPixelPng(lib, result.assetId, join(out, 'layers'), { mode: 'layers', frame: 'f1' })).toBe(2)
    const separate = decodePng(await readFile(join(out, 'layers/frame-0001-layer-0002.png')))
    expect(pixelAt(separate, 1, 1)).toBe('#0000ff')
    expect(await stage.commitVersion('human')).toMatchObject({ version: 1 })
    expect(await exportPixelPng(lib, result.assetId, join(out, 'selected.png'), { mode: 'merged', frame: 'f2', version: 1 })).toBe(1)
    expect(decodePng(await readFile(join(out, 'selected.png')))).toEqual(second)
  })

  it('rejects truncated files without creating an asset', async () => {
    const lib = await tempLibrary()
    const bytes = await readFile(fixture)
    expect(() => parseAseprite(bytes.subarray(0, -1))).toThrow('Aseprite')
    await expect(importAseprite(lib, __filename, { name: '깨진 파일' })).rejects.toThrow('Aseprite')
    expect(await listAssetIds(lib)).toEqual([])
  })
})
