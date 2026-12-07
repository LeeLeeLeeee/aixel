import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng, encodePng, pixelAt, type Rgba } from '../../src/core/png'
import { directionPictures } from '../../src/core/stages/pictures'
import { readRigChecks } from '../../src/core/stages/rigStages'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const LIGHT = '#eeeeee'

function image(width: number, height: number, cells: [number, number, string][]): Rgba {
  const data = new Uint8Array(width * height * 4)
  for (const [x, y, hex] of cells) {
    const n = parseInt(hex.slice(1), 16)
    data.set([n >> 16, (n >> 8) & 255, n & 255, 255], (y * width + x) * 4)
  }
  return { width, height, data }
}

const doc = (layers: PixelDocument['layers'], frames: string[], directions?: PixelDocument['directions']): PixelDocument => ({
  schemaVersion: PIXEL_SCHEMA_VERSION, width: 4, height: 4, palette: [DARK, RED, LIGHT],
  frames: frames.map((id) => ({ id, durationMs: 100 })), tags: [], layers, ...(directions ? { directions } : {})
})

const colour = (url: string, x: number, y: number): string | null =>
  pixelAt(decodePng(Buffer.from(url.slice('data:image/png;base64,'.length), 'base64')), x, y)

describe('07 방향 그림을 방향마다 보인다', () => {
  it('기준 그림, 그린 방향, 뒤집은 방향을 세트 순서대로 낸다', async () => {
    const lib = await tempLibrary()
    const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED, LIGHT] })
    const asset = await openAsset(lib, assetId)
    const put = async (picture: Rgba) => asset.blobs.put(encodePng(picture), 'png')
    const setup = doc([{ id: 'body', kind: 'pixel', visible: true, name: '몸', cels: { f1: { image: await put(image(4, 4, [[0, 0, RED]])), x: 0, y: 0, z: 0 } } }], ['f1'])
    const directions = doc([{
      id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림',
      cels: { 'dir-n': { image: await put(image(4, 4, [[1, 1, LIGHT]])), x: 0, y: 0, z: 0 }, 'dir-e': { image: await put(image(4, 4, [[0, 2, DARK]])), x: 0, y: 0, z: 0 } }
    }], ['dir-n', 'dir-e'], { set: 'top-down', base: 's', drawn: { n: 'dir-n', e: 'dir-e' }, flip: { w: 'e' } })

    const pictures = await directionPictures(asset, directions, setup)
    expect(pictures?.map(({ direction, kind }) => `${direction}:${kind}`)).toEqual(['s:base', 'e:drawn', 'n:drawn', 'w:flip'])
    // A drawn direction names its frame, so a check on that frame is shown (and zoomed) on that picture.
    expect(pictures?.map(({ frameId }) => frameId ?? null)).toEqual([null, 'dir-e', 'dir-n', null])
    const [base, east, north, west] = pictures!
    expect(colour(base.preview, 0, 0)).toBe(RED)
    expect(colour(north.preview, 1, 1)).toBe(LIGHT)
    expect(colour(east.preview, 0, 2)).toBe(DARK)
    // w mirrors e: the cell at the left edge comes out at the right edge.
    expect([colour(west.preview, 3, 2), colour(west.preview, 0, 2)]).toEqual([DARK, null])
    // Without the setup version the base (and what mirrors it) is left out, the drawn ones stay.
    expect((await directionPictures(asset, directions, null))?.map(({ direction }) => direction)).toEqual(['e', 'n', 'w'])
    expect(await directionPictures(asset, setup, null)).toBeNull()
  })

  it('방향 검사 ID를 사람 말로 바꾼다', () => {
    const checks = readRigChecks([
      { id: 'n-height', ok: false, detail: 'n · 키 40px · 기준 48px' },
      { id: 'sw-outlineGaps', ok: true, detail: 'sw · 남은 흠 0칸' },
      { id: 'crumbs', ok: true, detail: '부스러기 없음' }
    ])
    expect(checks.map(({ label, text }) => [label, text])).toEqual([
      ['위쪽(뒷면) · 키', '위쪽(뒷면) · 키 40px · 기준 48px'],
      ['왼쪽 아래 · 외곽선 끊김', '왼쪽 아래 · 남은 흠 0칸'],
      ['부스러기', '부스러기 없음']
    ])
  })
})
