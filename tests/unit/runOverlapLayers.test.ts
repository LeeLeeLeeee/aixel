import { describe, expect, it } from 'vitest'
import { createAsset } from '../../src/core/asset'
import { compareRun, takeRun } from '../../src/core/aiDraft'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { PREVIEW_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { tempLibrary } from './helpers'

const RED = '#ff0000'
const BLUE = '#0000ff'
const GREEN = '#00ff00'

/**
 * W74 fix9 리뷰 1: while an AI run works, the person paints one layer and the AI another at the same place. Cell by
 * cell per layer nothing overlaps, yet whichever layer is on top hides the other; the place is a 겹친 칸 to pick.
 */
async function fixture() {
  const asset = await createAsset(await tempLibrary(), { kind: 'character', method: 'pixel', name: '두 레이어' })
  const ctx = { blobs: asset.blobs }
  const picture = async (cells: [number, number, string][]) => {
    const image = blankImage(2, 2)
    for (const [x, y, color] of cells) setPixel(image, x, y, color)
    return asset.blobs.put(encodePng(image), 'png')
  }
  const doc = async (low: [number, number, string][], high: [number, number, string][]): Promise<PixelDocument> => ({
    schemaVersion: PIXEL_SCHEMA_VERSION, width: 2, height: 2, palette: [RED, BLUE, GREEN],
    frames: [{ id: 'f1', durationMs: 100 }], tags: [],
    layers: [
      { id: 'low', name: '아래', visible: true, kind: 'pixel', cels: { f1: { image: await picture(low), x: 0, y: 0, z: 0 } } },
      { id: 'high', name: '위', visible: true, kind: 'pixel', cels: { f1: { image: await picture(high), x: 0, y: 0, z: 0 } } }
    ]
  })
  const base = await doc([[0, 0, RED]], [])
  const shown = async (d: PixelDocument, x: number, y: number) => pixelAt(await renderFrame(d, ctx, 'f1', PREVIEW_KINDS), x, y)
  return { asset, ctx, base, doc, shown }
}

describe('겹친 칸 · 다른 레이어의 같은 자리', () => {
  it('counts the AI on one layer and the person on another at one place as a 겹친 칸', async () => {
    const { ctx, base, doc } = await fixture()
    const ai = await doc([[0, 0, RED]], [[1, 1, BLUE]])
    const mine = await doc([[0, 0, RED], [1, 1, GREEN]], [])
    const cmp = await compareRun(base, ai, mine, ctx)
    expect(cmp.aiCells).toEqual([])
    expect(cmp.overlaps).toEqual([expect.objectContaining({ layerId: 'high', frameId: 'f1', x: 1, y: 1, ai: BLUE })])
    expect(cmp.mineCount).toBe(1)
  })

  it('keeps other places and the same colour as they were', async () => {
    const { ctx, base, doc } = await fixture()
    const apart = await compareRun(base, await doc([[0, 0, RED]], [[1, 1, BLUE]]), await doc([[0, 0, RED], [0, 1, GREEN]], []), ctx)
    expect(apart.overlaps).toEqual([])
    expect(apart.aiCells).toHaveLength(1)
    const same = await compareRun(base, await doc([[0, 0, RED]], [[1, 1, GREEN]]), await doc([[0, 0, RED], [1, 1, GREEN]], []), ctx)
    expect(same.overlaps).toEqual([])
  })

  it('keeps the painted cell in sight when the person keeps theirs, and takes the AI cell when picked', async () => {
    const { asset, ctx, base, doc, shown } = await fixture()
    const ai = await doc([[0, 0, RED]], [[1, 1, BLUE]])
    const mine = await doc([[0, 0, RED], [1, 1, GREEN]], [])
    for (const [keep, colour] of [['mine', GREEN], ['ai', BLUE]] as const) {
      const stage = new StageStore<PixelDocument>(asset, keep === 'mine' ? '04-touch' : '03-clean')
      await stage.createDraft(mine, 'human')
      await takeRun({
        stage, base, ai, ctx, runId: 'r1', draftHash: documentHash(mine), reason: '받기',
        picks: [{ layerId: 'high', frameId: 'f1', x: 1, y: 1, keep }]
      })
      expect(await shown((await stage.readDraft()).document, 1, 1)).toBe(colour)
    }
  })
})
