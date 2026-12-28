import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng, encodePng, pixelAt, type Rgba } from '../../src/core/png'
import { directionPictureChecks, initialDirectionSet } from '../../src/core/stages/directionParts'
import { directionPictures } from '../../src/core/stages/pictures'
import { readRigChecks } from '../../src/core/stages/rigStages'
import { withFlips } from '../../src/shared/rig'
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

describe('방향 그림을 방향마다 보인다', () => {
  it('좌우의 실제 키가 3px 넘게 다를 때만 알린다', async () => {
    const lib = await tempLibrary()
    const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
    const asset = await openAsset(lib, assetId)
    const cel = async (height: number) => ({
      image: await asset.blobs.put(encodePng(image(4, 8, [[1, 8 - height, RED], [1, 7, RED]])), 'png'), x: 0, y: 0, z: 0
    })
    const check = async (height: number) => {
      const directions = doc([{
        id: 'generated-directions', kind: 'pixel', visible: true, name: '방향 그림',
        cels: { ne: await cel(8), nw: await cel(height) }
      }], ['ne', 'nw'], { set: 'quarter', base: 'se', drawn: { ne: 'ne', nw: 'nw' }, flip: { sw: 'se' } })
      return directionPictureChecks(asset, { ...directions, height: 8 })
    }
    expect(await check(5)).toEqual([])
    expect(await check(4)).toMatchObject([{ id: 'ne-pairHeight', level: 'notice', frameId: 'nw' }])
  })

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
    expect(west).toMatchObject({ direction: 'w', kind: 'flip', flipFrom: 'e' })
    expect(west.size).toEqual({ height: 1, bottom: 2 })
    expect(colour(base.preview, 0, 0)).toBe(RED)
    expect(colour(north.preview, 1, 1)).toBe(LIGHT)
    expect(colour(east.preview, 0, 2)).toBe(DARK)
    // w mirrors e: the cell at the left edge comes out at the right edge.
    expect([colour(west.preview, 3, 2), colour(west.preview, 0, 2)]).toEqual([DARK, null])
    // Without the setup version the base (and what mirrors it) is left out, the drawn ones stay.
    expect((await directionPictures(asset, directions, null))?.map(({ direction }) => direction)).toEqual(['e', 'n', 'w'])
    expect(await directionPictures(asset, setup, null)).toBeNull()
  })

  it('탑뷰의 오른쪽 기준과 쿼터뷰의 두 반전 쌍에 실제 원본을 붙인다', async () => {
    const lib = await tempLibrary()
    const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '시험', palette: [DARK, RED] })
    const asset = await openAsset(lib, assetId)
    const img = await asset.blobs.put(encodePng(image(4, 4, [[0, 0, RED]])), 'png')
    const layer = { id: 'body', kind: 'pixel' as const, visible: true, name: '몸',
      cels: { f1: { image: img, x: 0, y: 0, z: 0 } } }
    const setup = doc([layer], ['f1'])
    const topMeta = { ...asset.meta, directionSet: 'top-down' as const }
    const topGame = { view: 'top' as const }
    expect(initialDirectionSet({ ...topMeta, partRig: undefined }, null, topGame).base).toBe('s')
    expect(initialDirectionSet({ ...topMeta, partRig: 'biped' }, null, topGame).base).toBe('s')
    const topSet = initialDirectionSet({ ...topMeta, partRig: 'quadruped' }, null, topGame)
    const quarterSet = initialDirectionSet({ ...asset.meta, directionSet: 'quarter' }, null, { view: 'side' })
    const top = doc([layer], ['f1'], withFlips(topSet))
    const quarter = doc([layer], ['f1'], withFlips({ ...quarterSet, drawn: { ne: 'f1' } }))

    expect(await directionPictures(asset, top, setup)).toMatchObject([
      { direction: 'e', kind: 'base' }, { direction: 'w', kind: 'flip', flipFrom: 'e' }
    ])
    expect(await directionPictures(asset, quarter, setup)).toMatchObject([
      { direction: 'se', kind: 'base' }, { direction: 'ne', kind: 'drawn' },
      { direction: 'sw', kind: 'flip', flipFrom: 'se' }, { direction: 'nw', kind: 'flip', flipFrom: 'ne' }
    ])
    expect(await directionPictures(asset, quarter, null)).toMatchObject([
      { direction: 'ne', kind: 'drawn' }, { direction: 'nw', kind: 'flip', flipFrom: 'ne' }
    ])
    quarter.directions = withFlips({ set: 'quarter', base: 'se', drawn: { ne: 'missing', sw: 'f1' }, flip: {} })
    expect(await directionPictures(asset, quarter, setup)).toMatchObject([
      { direction: 'se', kind: 'base' }, { direction: 'sw', kind: 'drawn' }
    ])
  })

  it('방향 검사 ID를 사람 말로 바꾼다', () => {
    const checks = readRigChecks([
      { id: 'n-height', ok: false, detail: 'n · 키 40px · 기준 48px' },
      { id: 'sw-outlineGaps', ok: true, detail: 'sw · 남은 흠 0칸' },
      { id: 'crumbs', ok: true, detail: '부스러기 없음' },
      { id: 'ne-outlineClumps', ok: true, severity: 'warning', detail: 'ne · 남은 흠 2칸', cells: [[12, 12], [16, 17]] }
    ])
    expect(checks.map(({ label, text }) => [label, text])).toEqual([
      ['위쪽(뒷면) · 키', '위쪽(뒷면) · 키 40px · 기준 48px'],
      ['왼쪽 아래 · 외곽선 끊김', '왼쪽 아래 · 남은 흠 0칸'],
      ['부스러기', '부스러기 없음'],
      ['오른쪽 위 · 외곽선 뭉침', '오른쪽 위 · 남은 흠 2칸']
    ])
    expect(checks[3]).toMatchObject({ ok: false, cellCount: 2, cells: [{ x: 12, y: 12 }, { x: 16, y: 17 }] })
  })
})
