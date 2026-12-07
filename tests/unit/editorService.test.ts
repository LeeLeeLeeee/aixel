import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng, encodePng, pixelAt, blankImage, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { ConflictError, EditorSession } from '../../src/main/editorService'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const GREEN = '#8ea26a'

async function setup(): Promise<{ session: EditorSession; ai: StageStore<PixelDocument> }> {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED, GREEN] })
  const session = await EditorSession.open(lib.root, assetId)
  const ai = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
  return { session, ai }
}

const cellsAt = async (session: EditorSession, x: number, y: number): Promise<string | null> => {
  const view = await session.view()
  return view.layers[0].cells[y * view.width + x]
}

async function aiPaint(ai: StageStore<PixelDocument>, x: number, y: number, before: string | null, after: string): Promise<void> {
  const draft = await ai.readDraft()
  await ai.applyEdit({ author: 'run:r1', reason: '시험 AI 편집', baseHash: documentHash(draft.document), changes: [{ type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x, y, before, after }] } as never] })
}

describe('editor session', () => {
  it('applies a person’s edit after an AI edit elsewhere, and refuses one on the same cell', async () => {
    const { session, ai } = await setup()
    const seen = await session.view()
    await aiPaint(ai, 0, 0, null, RED)
    // The person drew (5, 0) from the picture they saw before the AI edit: still goes in.
    await session.act({ type: 'cells', layerId: 'body', cells: [{ x: 5, y: 0, before: null, after: GREEN }] })
    expect(await cellsAt(session, 5, 0)).toBe(GREEN)
    expect(await cellsAt(session, 0, 0)).toBe(RED)
    // Same cell the AI changed: their before (transparent) no longer matches.
    await expect(session.act({ type: 'cells', layerId: 'body', cells: [{ x: 0, y: 0, before: null, after: GREEN }] })).rejects.toBeInstanceOf(ConflictError)
    expect(await cellsAt(session, 0, 0)).toBe(RED)
    expect(seen.history).toEqual([])
    const view = await session.view()
    expect(view.history.map((h) => h.who)).toEqual(['사람', '실행 r1'])
    expect(view.history[0]).toMatchObject({ reason: '손으로 고침', amount: '1칸' })
  })

  it('undoes person and AI edits newest first from one history', async () => {
    const { session, ai } = await setup()
    await session.act({ type: 'cells', layerId: 'body', cells: [{ x: 5, y: 0, before: null, after: GREEN }] })
    await aiPaint(ai, 0, 0, null, RED)
    expect(await session.undo()).toContain('실행 r1')
    expect(await cellsAt(session, 0, 0)).toBeNull()
    expect(await session.undo()).toContain('사람')
    expect(await cellsAt(session, 5, 0)).toBeNull()
    expect(await session.redo()).toContain('사람')
    expect((await session.view()).canRedo).toBe(true)
  })

  it('refuses colours outside the palette and repaints cells when a palette colour is changed', async () => {
    const { session } = await setup()
    await expect(session.act({ type: 'cells', layerId: 'body', cells: [{ x: 0, y: 0, before: null, after: '#ffffff' }] })).rejects.toThrow('팔레트 밖')
    await session.act({ type: 'addColor', color: '#ffffff' })
    await session.act({ type: 'editColor', from: RED, to: '#ff0000' })
    const view = await session.view()
    expect(view.palette).toEqual([DARK, '#ff0000', GREEN, '#ffffff'])
    expect(view.layers[0].cells[2 * view.width + 4]).toBe('#ff0000')
    await expect(session.act({ type: 'addColor', color: DARK })).rejects.toThrow('이미 팔레트')
    expect(view.history[0]).toMatchObject({ reason: `팔레트 색 고침 ${RED} → #ff0000`, amount: '1칸' })
  })

  it('adds, renames, hides and reorders layers; reference layers are locked', async () => {
    const { session } = await setup()
    await session.act({ type: 'addLayer', kind: 'fx', name: '궤적' })
    let view = await session.view()
    const fx = view.layers[1]
    expect(fx).toMatchObject({ name: 'fx.궤적', kind: 'fx', lockedWhy: null })
    await expect(session.act({ type: 'renameLayer', layerId: fx.id, name: '궤적2' })).rejects.toThrow('fx.')
    await session.act({ type: 'renameLayer', layerId: fx.id, name: 'fx.불똥' })
    await session.act({ type: 'setLayerVisible', layerId: 'body', visible: false })
    await session.act({ type: 'moveLayer', layerId: fx.id, delta: -1 })
    const dir = await tempDir()
    const ref = blankImage(6, 4)
    setPixel(ref, 0, 0, '#96a662')
    const refPath = `${dir}/옛 손질본.png`
    await (await import('node:fs/promises')).writeFile(refPath, encodePng(ref))
    await session.addReference(refPath)
    view = await session.view()
    expect(view.layers.map((l) => l.name)).toEqual(['옛 손질본', 'fx.불똥', '몸'])
    expect(view.layers[2].visible).toBe(false)
    expect(view.layers[0].lockedWhy).toContain('밑그림')
    expect(view.layers[0].cells[0]).toBe('#96a662')
  })

  it('draws on a cel smaller than the canvas by widening it, and undo puts the small cel back', async () => {
    const { session, ai } = await setup()
    const draft = await ai.readDraft()
    const small = blankImage(2, 2)
    setPixel(small, 0, 0, DARK)
    const ref = await ai.asset.blobs.put(encodePng(small), 'png')
    const layers = draft.document.layers.map((l) => (l.kind === 'pixel' ? { ...l, cels: { f1: { image: ref, x: 3, y: 1, z: 0 } } } : l))
    await ai.applyEdit({ author: 'tool:test', reason: '작은 셀', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers'], before: draft.document.layers as never, after: layers as never }] })
    await session.act({ type: 'cells', layerId: 'body', cells: [{ x: 0, y: 3, before: null, after: RED }] })
    const after = await ai.readDraft()
    const cel = after.document.layers[0].kind === 'pixel' ? after.document.layers[0].cels.f1 : undefined
    expect(cel).toMatchObject({ x: 0, y: 0 })
    const image = decodePng(await ai.asset.blobs.get(cel?.image ?? ref))
    expect([image.width, pixelAt(image, 3, 1), pixelAt(image, 0, 3)]).toEqual([6, DARK, RED])
    await session.undo()
    const undone = await ai.readDraft()
    expect(undone.document.layers[0].kind === 'pixel' && undone.document.layers[0].cels.f1).toMatchObject({ x: 3, y: 1 })
  })

  it('confirms a version only when the draft differs from the last one', async () => {
    const { session } = await setup()
    expect((await session.view()).commitWhy).toBeNull()
    expect(await session.commit()).toBe(1)
    const view = await session.view()
    expect(view.commitWhy).toContain('v1')
    expect(view.compare?.label).toBe('확정한 판 v1')
  })

  it('notices a change written by another process', async () => {
    const { session, ai } = await setup()
    await session.view()
    const seen = new Promise<void>((resolve) => session.watch(resolve))
    await aiPaint(ai, 1, 0, null, RED)
    await seen
    session.close()
  })
})
