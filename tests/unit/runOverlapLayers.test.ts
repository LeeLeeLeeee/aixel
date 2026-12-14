import { describe, expect, it } from 'vitest'
import { createAsset } from '../../src/core/asset'
import { compareRun, takeRun } from '../../src/core/aiDraft'
import { PIXEL_SCHEMA_VERSION, type PixelDocument } from '../../src/core/methods/pixel/document'
import { layerGrid } from '../../src/core/methods/pixel/grid'
import { PREVIEW_KINDS, renderFrame } from '../../src/core/methods/pixel/render'
import { blankImage, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { tempLibrary } from './helpers'

const RED = '#ff0000'
const BLUE = '#0000ff'
const GREEN = '#00ff00'

type Cells = [number, number, string][]
type Layers = { low?: Cells; mid?: Cells; high?: Cells }

/**
 * W74 fix9 리뷰 1, fix11: while an AI run works, the person and the AI change the same place (frame, x, y), on the
 * same layer or not. The place is one 겹친 칸, picked as a whole: every layer there takes the picked side.
 */
async function fixture() {
  const asset = await createAsset(await tempLibrary(), { kind: 'character', method: 'pixel', name: '세 레이어' })
  const ctx = { blobs: asset.blobs }
  const picture = async (cells: Cells = []) => {
    const image = blankImage(2, 2)
    for (const [x, y, color] of cells) setPixel(image, x, y, color)
    return asset.blobs.put(encodePng(image), 'png')
  }
  const doc = async (layers: Layers, hidden: string[] = [], palette = [RED, BLUE, GREEN]): Promise<PixelDocument> => ({
    schemaVersion: PIXEL_SCHEMA_VERSION, width: 2, height: 2, palette,
    frames: [{ id: 'f1', durationMs: 100 }], tags: [],
    layers: await Promise.all((['low', 'mid', 'high'] as const).map(async (id) => ({
      id, name: id, visible: !hidden.includes(id), kind: 'pixel' as const, cels: { f1: { image: await picture(layers[id]), x: 0, y: 0, z: 0 } }
    })))
  })
  const base = await doc({ low: [[0, 0, RED]] })
  const shown = async (d: PixelDocument, x: number, y: number) => pixelAt(await renderFrame(d, ctx, 'f1', PREVIEW_KINDS), x, y)?.slice(0, 7) ?? null
  const column = async (d: PixelDocument, x: number, y: number) =>
    Promise.all(d.layers.map(async (layer) => (await layerGrid(d, ctx, layer, 'f1')).cells[y * 2 + x]))
  const stageIds = ['02-pixel', '03-clean', '04-touch']
  let stages = 0
  /** Takes the run into a fresh stage draft holding `mine`, every overlap picked `keep`. */
  const take = async (ai: PixelDocument, mine: PixelDocument, keep: 'mine' | 'ai') => {
    const stage = new StageStore<PixelDocument>(asset, stageIds[stages++])
    await stage.createDraft(mine, 'human')
    const cmp = await compareRun(base, ai, mine, ctx)
    await takeRun({
      stage, base, ai, ctx, runId: 'r1', draftHash: documentHash(mine), reason: '받기',
      picks: cmp.overlaps.map(({ layerId, frameId, x, y }) => ({ layerId, frameId, x, y, keep }))
    })
    return { cmp, saved: (await stage.readDraft()).document }
  }
  return { asset, ctx, base, doc, shown, column, take }
}

describe('겹친 칸 · 칸 전체를 한 덩어리로', () => {
  it('counts the AI on one layer and the person on another at one place as one 겹친 칸', async () => {
    const { ctx, base, doc } = await fixture()
    const ai = await doc({ low: [[0, 0, RED]], high: [[1, 1, BLUE]] })
    const mine = await doc({ low: [[0, 0, RED], [1, 1, GREEN]] })
    const cmp = await compareRun(base, ai, mine, ctx)
    expect(cmp.aiCells).toEqual([])
    expect(cmp.overlaps).toEqual([expect.objectContaining({ frameId: 'f1', x: 1, y: 1, ai: BLUE, mine: GREEN })])
    // The place is picked, not counted as the person's own.
    expect(cmp.mineCount).toBe(0)
  })

  it('leaves other places and the very same change alone, and counts the same shown colour on other layers', async () => {
    const { ctx, base, doc } = await fixture()
    const apart = await compareRun(base, await doc({ low: [[0, 0, RED]], high: [[1, 1, BLUE]] }), await doc({ low: [[0, 0, RED], [0, 1, GREEN]] }), ctx)
    expect(apart.overlaps).toEqual([])
    expect(apart.aiCells).toHaveLength(1)
    const sameLayer = await compareRun(base, await doc({ low: [[0, 0, RED], [1, 1, GREEN]] }), await doc({ low: [[0, 0, RED], [1, 1, GREEN]] }), ctx)
    expect(sameLayer.overlaps).toEqual([])
    const otherLayer = await compareRun(base, await doc({ low: [[0, 0, RED]], high: [[1, 1, GREEN]] }), await doc({ low: [[0, 0, RED], [1, 1, GREEN]] }), ctx)
    expect(otherLayer.overlaps).toHaveLength(1)
  })

  // 리뷰 fix9b 1: the person on the upper layer, the AI on the lower one. 「AI 것」 showed the AI colour beforehand
  // but the person's upper cell hid it once saved.
  it('shows the picked side, and the preview colours are what the saved picture shows', async () => {
    const { base, doc, shown, column, take } = await fixture()
    const ai = await doc({ low: [[0, 0, RED], [1, 1, BLUE]] })
    const mine = await doc({ low: [[0, 0, RED]], high: [[1, 1, GREEN]] })
    for (const [keep, side] of [['mine', mine], ['ai', ai]] as const) {
      const { cmp, saved } = await take(ai, mine, keep)
      expect(cmp.overlaps).toHaveLength(1)
      const [overlap] = cmp.overlaps
      expect(await shown(saved, 1, 1)).toBe(keep === 'mine' ? GREEN : BLUE)
      expect(await shown(saved, 1, 1)).toBe(keep === 'mine' ? overlap.mine : overlap.ai)
      expect(await column(saved, 1, 1)).toEqual(await column(side, 1, 1))
    }
    expect(await column(base, 1, 1)).toEqual([null, null, null])
  })

  // 리뷰 fix9b 2: both painted the lower cell green and the AI also painted the upper cell blue; the blue went in
  // without a pick and hid the person's green.
  it('asks about a place where both changed the same layer alike and the AI another layer too', async () => {
    const { doc, shown, take } = await fixture()
    const ai = await doc({ low: [[0, 0, RED], [1, 1, GREEN]], high: [[1, 1, BLUE]] })
    const mine = await doc({ low: [[0, 0, RED], [1, 1, GREEN]] })
    const { cmp, saved } = await take(ai, mine, 'mine')
    expect(cmp.aiCells).toEqual([])
    expect(cmp.overlaps).toEqual([expect.objectContaining({ x: 1, y: 1, mine: GREEN, ai: BLUE })])
    expect(await shown(saved, 1, 1)).toBe(GREEN)
  })

  // 리뷰 fix9b 3: the person painted green low and blue in the (hidden) middle, the AI blue on top. One side is
  // taken whole, hidden layers too, so no layer of the other side is left behind.
  it('takes every layer of the picked side at the place, never a mix', async () => {
    const { doc, shown, column, take } = await fixture()
    const ai = await doc({ low: [[0, 0, RED]], high: [[1, 1, BLUE]] }, ['mid'])
    const mine = await doc({ low: [[0, 0, RED], [1, 1, GREEN]], mid: [[1, 1, BLUE]] }, ['mid'])
    for (const [keep, side] of [['mine', mine], ['ai', ai]] as const) {
      const { cmp, saved } = await take(ai, mine, keep)
      expect(cmp.overlaps).toHaveLength(1)
      expect(await column(saved, 1, 1)).toEqual(await column(side, 1, 1))
      expect(await shown(saved, 1, 1)).toBe(keep === 'mine' ? cmp.overlaps[0].mine : cmp.overlaps[0].ai)
    }
  })

  it('gives the colour the place shows for an AI-only cell under a layer that covers it', async () => {
    const { ctx, doc, shown } = await fixture()
    const start = await doc({ low: [[0, 0, RED]], high: [[1, 1, GREEN]] })
    const ai = await doc({ low: [[0, 0, RED], [1, 1, BLUE]], high: [[1, 1, GREEN]] })
    const mine = await doc({ low: [[0, 0, BLUE]], high: [[1, 1, GREEN]] })
    const cmp = await compareRun(start, ai, mine, ctx)
    expect(cmp.aiCells).toEqual([expect.objectContaining({ layerId: 'low', x: 1, y: 1, ai: BLUE, shown: GREEN })])
    expect(await shown(ai, 1, 1)).toBe(GREEN)
  })

  // fix11 리뷰 1: the AI clears the upper cell and paints the lower one blue at one place; the person drops blue from
  // the palette meanwhile. The blue cannot go in, so nothing of the AI's goes in there: the place stays as it is.
  it('leaves a place as the draft has it when one of the AI cells there cannot go in', async () => {
    const { asset, ctx, doc, column } = await fixture()
    const start = await doc({ low: [[0, 0, RED]], high: [[1, 1, RED]] })
    const ai = await doc({ low: [[0, 0, RED], [1, 1, BLUE]], high: [[0, 1, GREEN]] })
    const mine = await doc({ low: [[0, 0, RED]], high: [[1, 1, RED]] }, [], [RED, GREEN])
    const cmp = await compareRun(start, ai, mine, ctx)
    expect(cmp.aiCells.filter(({ x, y }) => x === 1 && y === 1).map(({ outside }) => outside)).toEqual([true, true])
    expect(cmp.aiCells.find(({ x, y }) => x === 0 && y === 1)?.outside).toBeUndefined()
    const stage = new StageStore<PixelDocument>(asset, '04-touch')
    await stage.createDraft(mine, 'human')
    const taken = await takeRun({ stage, base: start, ai, ctx, runId: 'r1', draftHash: documentHash(mine), reason: '받기', picks: [], cellsOnly: true })
    const saved = (await stage.readDraft()).document
    expect(await column(saved, 1, 1)).toEqual(await column(mine, 1, 1))
    expect(await column(saved, 0, 1)).toEqual([null, null, GREEN])
    expect(taken.skipped).toBe(2)
  })

  // fix11c: 「팔레트 밖」 is judged by the palette after accepting. The AI adds a colour, paints it low and clears the
  // upper cell at one place.
  const newColour = async () => {
    const f = await fixture()
    const NEW = '#123456'
    const start = await f.doc({ low: [[0, 0, RED]], high: [[1, 1, RED]] })
    const ai = await f.doc({ low: [[0, 0, RED], [1, 1, NEW]], high: [[0, 1, GREEN]] }, [], [RED, BLUE, GREEN, NEW])
    const mine = await f.doc({ low: [[0, 0, RED]], high: [[1, 1, RED]] })
    const stage = new StageStore<PixelDocument>(f.asset, '04-touch')
    await stage.createDraft(mine, 'human')
    const take = (cellsOnly: boolean) => takeRun({ stage, base: start, ai, ctx: f.ctx, runId: 'r1', draftHash: documentHash(mine), reason: '받기', picks: [], cellsOnly })
    return { ...f, NEW, ai, mine, stage, take }
  }

  // (가) With the palette edit the new colour is inside the palette after accepting: the place goes in whole.
  it('takes the cells in a colour the AI added when its palette edit goes in too', async () => {
    const { NEW, ai, stage, column, take } = await newColour()
    const taken = await take(false)
    expect(taken.rig).toBe(true)
    const saved = (await stage.readDraft()).document
    expect(saved.palette).toContain(NEW)
    expect(await column(saved, 1, 1)).toEqual(await column(ai, 1, 1))
    expect(taken.skipped).toBe(0)
  })

  // (나) Cells only: the palette edit stays out, so nothing of the AI's goes in at that place, the cleared upper
  // cell neither.
  it('leaves the whole place as the draft has it when only the cells go in', async () => {
    const { NEW, mine, stage, column, take } = await newColour()
    const taken = await take(true)
    expect(taken.rig).toBe(false)
    const saved = (await stage.readDraft()).document
    expect(saved.palette).not.toContain(NEW)
    expect(await column(saved, 1, 1)).toEqual(await column(mine, 1, 1))
    expect(await column(saved, 0, 1)).toEqual([null, null, GREEN])
    expect(taken.skipped).toBe(2)
  })
})
