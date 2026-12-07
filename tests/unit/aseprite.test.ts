import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { describe, expect, it, vi } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importAseprite } from '../../src/core/importAseprite'
import { libraryPaths, listAssetIds } from '../../src/core/library'
import { parseAseprite } from '../../src/core/methods/pixel/aseprite'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { exportPixelPng } from '../../src/core/methods/pixel/exportPng'
import { decodePng, pixelAt } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { RED, tempDir, tempLibrary } from './helpers'

const fixture = join(__dirname, '../fixtures/m1-pixel.aseprite')
const fixtures = join(__dirname, '../fixtures/aseprite')

function firstFrameChunk(bytes: Buffer, type: number): Buffer {
  const end = 128 + bytes.readUInt32LE(128)
  for (let offset = 144; offset < end;) {
    const length = bytes.readUInt32LE(offset)
    if (bytes.readUInt16LE(offset + 4) === type) return bytes.subarray(offset, offset + length)
    offset += length
  }
  throw new Error(`missing chunk ${type.toString(16)}`)
}

function asepriteFrame(...chunks: Buffer[]): Buffer {
  const header = Buffer.alloc(16)
  header.writeUInt32LE(16 + chunks.reduce((sum, chunk) => sum + chunk.length, 0), 0)
  header.writeUInt16LE(0xf1fa, 4)
  header.writeUInt16LE(chunks.length, 6)
  return Buffer.concat([header, ...chunks])
}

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

  it.each([
    ['group', ['group.png']],
    ['linked', ['linked-1.png', 'linked-2.png']],
    ['old-palette', ['old-palette.png']],
    ['background', ['background.png']],
    ['grayscale', ['grayscale.png']]
  ] as const)('matches Aseprite frame PNGs for %s', async (name, expectedFiles) => {
    const lib = await tempLibrary()
    const { assetId } = await importAseprite(lib, join(fixtures, `${name}.aseprite`), { name })
    const out = await tempDir()
    expect(await exportPixelPng(lib, assetId, out, { mode: 'frames' })).toBe(expectedFiles.length)
    const actualFiles = (await readdir(out)).sort()
    expect(actualFiles).toHaveLength(expectedFiles.length)
    for (const [i, expectedFile] of expectedFiles.entries()) {
      const actual = decodePng(await readFile(join(out, actualFiles[i])))
      const expected = decodePng(await readFile(join(fixtures, expectedFile)))
      expect(actual).toEqual(expected)
    }
  })

  it('collects only the declared old palette entries and the colors used by the image', async () => {
    const { document } = parseAseprite(await readFile(join(fixtures, 'old-palette.aseprite')))
    expect(document.palette).toEqual(['#e9102b', '#04d351'])
  })

  it('reports tilemap cells, oversized cells, and broken compressed data in Korean', async () => {
    const original = await readFile(join(fixtures, 'grayscale.aseprite'))
    const tilemap = Buffer.from(original)
    firstFrameChunk(tilemap, 0x2005).writeUInt16LE(3, 13)
    expect(() => parseAseprite(tilemap)).toThrow('타일맵 셀')

    const oversized = Buffer.from(original)
    firstFrameChunk(oversized, 0x2005).writeUInt16LE(4, 22)
    expect(() => parseAseprite(oversized)).toThrow('셀 이미지 크기가 캔버스 범위를 벗어났습니다')

    const compressed = Buffer.from(original)
    firstFrameChunk(compressed, 0x2005)[26] = 0
    expect(() => parseAseprite(compressed)).toThrow('압축 이미지 데이터를 풀 수 없습니다')
  })

  it('bounds the total pixels of compressed cel images across frames', async () => {
    const original = await readFile(join(fixtures, 'old-palette.aseprite'))
    const side = 4096
    const layer = firstFrameChunk(original, 0x2004)
    const cel = firstFrameChunk(original, 0x2005)
    const large = Buffer.concat([cel.subarray(0, 26), deflateSync(Buffer.alloc(side * side))])
    large.writeUInt32LE(large.length, 0)
    large.writeUInt16LE(side, 22)
    large.writeUInt16LE(side, 24)
    const bytes = Buffer.concat([
      original.subarray(0, 128),
      asepriteFrame(layer, large), asepriteFrame(large), asepriteFrame(large), asepriteFrame(large), asepriteFrame(cel)
    ])
    bytes.writeUInt32LE(bytes.length, 0)
    bytes.writeUInt16LE(5, 6)
    bytes.writeUInt16LE(side, 8)
    bytes.writeUInt16LE(side, 10)
    expect(() => parseAseprite(bytes)).toThrow('셀 이미지 픽셀이 67108864개를 넘습니다')
  })

  it('reports when some frames of a reference layer have no image', async () => {
    const bytes = await readFile(join(fixtures, 'linked.aseprite'))
    firstFrameChunk(bytes, 0x2004).writeUInt16LE(65, 6)
    const secondCel = 128 + bytes.readUInt32LE(128) + 16
    bytes[secondCel + 12] = 0
    expect(() => parseAseprite(bytes)).toThrow('참고 레이어의 일부 또는 모든 프레임에 그림이 없습니다')
  })

  it('keeps a failed import out of the library and removes its staged files', async () => {
    const lib = await tempLibrary()
    const createDraft = vi.spyOn(StageStore.prototype, 'createDraft').mockImplementationOnce(async function () {
      expect(await listAssetIds(lib)).toEqual([])
      throw new Error('작업본 저장 실패')
    })
    try {
      await expect(importAseprite(lib, fixture, { name: '저장에 실패한 파일' })).rejects.toThrow('작업본 저장 실패')
      expect(await readdir(libraryPaths.assets(lib.root))).toEqual([])
    } finally {
      createDraft.mockRestore()
    }
  })
})
