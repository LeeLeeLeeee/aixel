import { describe, expect, it } from 'vitest'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { openAsset } from '../../src/core/asset'
import { prepareEffectWorkspace } from '../../src/core/effectFrames'
import { effectCutMark } from '../../src/core/kinds/effectBetween'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { settingsPath } from '../../src/core/stages/motions'
import { handEditedCuts } from '../../src/core/stages/plannedMotion'
import { EFFECT_FRAMES_STAGE } from '../../src/shared/kinds'
import { takeUnderlay } from '../../src/core/underlay'
import { importPicture } from '../../src/core/importPicture'
import { checkPixelDocument } from '../../src/core/methods/pixel/checks'
import { BODY_KINDS, currentCutCleanup, cutCleanupSource, renderFrame } from '../../src/core/methods/pixel/render'
import { strokeEdits } from '../../src/core/methods/pixel/tools/line'
import type { PixelDocument, RigPartLayer } from '../../src/core/methods/pixel/document'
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
  it('translates one motion cut as one undo and protects visible and hidden pixels at the edge', async () => {
    const { ai, session } = await setup()
    const stage = new StageStore<PixelDocument>(ai.asset, `motion-${randomUUID()}`)
    const dot = blankImage(5, 5)
    setPixel(dot, 1, 1, RED)
    const image = await ai.asset.blobs.put(encodePng(dot), 'png')
    const cel = { image, x: 1, y: 1, z: 0, dither: [{ x: 1, y: 1 }] }
    const hidden = { ...cel, x: 3, y: 3 }
    const pose = { partId: 'foot', shapeId: 'shoe', x: 1, y: 0, z: 0, swap: {} }
    const rig: RigPartLayer = { id: 'rig', name: '부위', kind: 'rig-part', visible: true,
      parts: [{ id: 'foot', name: '발', parent: null, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 } }],
      shapes: [{ id: 'shoe', partId: 'foot', name: '신발', image }], frames: { f1: [pose], f2: [pose] } }
    const cleanup = { x: 3, y: 4, before: null, after: GREEN }
    rig.cutCleanup = { f1: { source: cutCleanupSource(rig, 'f1'), cells: [cleanup] } }
    const before: PixelDocument = { ...pixelDocument(6, 6, [RED, GREEN]),
      frames: [{ id: 'f1', durationMs: 100 }, { id: 'f2', durationMs: 100 }],
      layers: [
        { id: 'paint', name: '그림', kind: 'pixel', visible: true, cels: { f1: cel, f2: cel } },
        { id: 'effect', name: 'fx.효과', kind: 'fx', visible: false, cels: { f1: hidden, f2: hidden } },
        rig,
        { id: 'reference', name: '밑바탕', kind: 'reference', visible: true, image, x: 0, y: 0, frameId: 'f1' }
      ]
    }
    await stage.createDraft(before, 'human')
    const editor = await EditorSession.open(session.root, ai.asset.meta.assetId, stage.stageId)
    const original = await editor.document()
    const move = { type: 'translateFrame', frameId: 'f1', dx: 0, dy: 1, expectedHash: documentHash(original) } as const
    await expect(editor.act({ ...move, dy: 2 })).rejects.toThrow('캔버스 밖')
    expect(await editor.document()).toEqual(original)
    await editor.act(move)
    const moved = await editor.document()
    const movedRig = moved.layers[2]
    if (movedRig.kind !== 'rig-part') throw new Error('부위 레이어가 없습니다')
    expect(currentCutCleanup(movedRig, 'f1')?.cells).toEqual([{ ...cleanup, y: 5 }])
    expect(moved.layers).toEqual([
      { ...original.layers[0], cels: { f1: { ...cel, y: 2 }, f2: cel } },
      { ...original.layers[1], cels: { f1: { ...hidden, y: 4 }, f2: hidden } },
      { ...original.layers[2], frames: { f1: [{ ...pose, y: 1 }], f2: [pose] }, cutCleanup: movedRig.cutCleanup },
      original.layers[3]
    ])
    const movedPicture = await renderFrame(moved, ai.asset, 'f1', BODY_KINDS)
    expect(pixelAt(movedPicture, 2, 3)).toBe(RED)
    expect(pixelAt(movedPicture, 3, 5)).toBe(GREEN)
    expect(await renderFrame(moved, ai.asset, 'f2', BODY_KINDS)).toEqual(await renderFrame(original, ai.asset, 'f2', BODY_KINDS))
    await editor.undo()
    expect(await editor.document()).toEqual(original)
    await editor.redo()
    expect(await editor.document()).toEqual(moved)
  })

  it('protects a cut with only hidden paint when redrawing, until the move is undone', async () => {
    const { ai, session } = await setup()
    const stage = new StageStore<PixelDocument>(ai.asset, `motion-${randomUUID()}`)
    const doc = pixelDocument(5, 5, [RED])
    const dot = blankImage(1, 1)
    setPixel(dot, 0, 0, RED)
    const image = await ai.asset.blobs.put(encodePng(dot), 'png')
    doc.frames.push({ id: 'f2', durationMs: 100 })
    doc.layers = [{ kind: 'pixel', id: 'hidden', name: '숨긴 그림', visible: false,
      cels: { f1: { image, x: 1, y: 1, z: 0 } } }]
    await stage.createDraft(doc, 'human')
    await writeFile(settingsPath(stage), '{}')
    const editor = await EditorSession.open(session.root, ai.asset.meta.assetId, stage.stageId)
    const protectedCuts = async () => handEditedCuts(stage, await stage.readDraft(), ['f1', 'f2'])
    expect(await protectedCuts()).toEqual([])
    await editor.act({ type: 'translateFrame', frameId: 'f1', dx: 0, dy: 1, expectedHash: documentHash(doc) })
    expect(await protectedCuts()).toEqual(['f1'])
    await editor.undo()
    expect(await protectedCuts()).toEqual([])
    await editor.redo()
    expect(await protectedCuts()).toEqual(['f1'])
  })

  it('moves a previously clipped pixel in by the full canvas width', async () => {
    const { ai, session } = await setup()
    const stage = new StageStore<PixelDocument>(ai.asset, `motion-${randomUUID()}`)
    const doc = pixelDocument(5, 5, [RED])
    const dot = blankImage(1, 1)
    setPixel(dot, 0, 0, RED)
    const image = await ai.asset.blobs.put(encodePng(dot), 'png')
    doc.layers = [{ kind: 'pixel', id: 'paint', name: '그림', visible: true,
      cels: { f1: { image, x: -1, y: 0, z: 0 } } }]
    await stage.createDraft(doc, 'human')
    const editor = await EditorSession.open(session.root, ai.asset.meta.assetId, stage.stageId)
    expect(pixelAt(await renderFrame(doc, ai.asset, 'f1', BODY_KINDS), 4, 0)).toBeNull()
    await editor.act({ type: 'translateFrame', frameId: 'f1', dx: 5, dy: 0, expectedHash: documentHash(doc) })
    expect(pixelAt(await renderFrame(await editor.document(), ai.asset, 'f1', BODY_KINDS), 4, 0)).toBe(RED)
  })

  it('preserves a legacy one-cut effect draft, including its undo and redo history', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({
      root: lib.root, name: '불씨', request: '불씨 이펙트', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 3, durationMs: 100, loop: true } }
    })
    const target = { root: lib.root, assetId: asset.meta.assetId, stageId: EFFECT_FRAMES_STAGE }
    const stage = new StageStore<PixelDocument>(asset, target.stageId)
    await stage.createDraft(pixelDocument(16, 16, [RED]), 'human')
    const editor = await EditorSession.open(target.root, target.assetId, target.stageId)
    await editor.act({ type: 'setDuration', frameId: 'f1', ms: 140 })
    await editor.act({ type: 'setDuration', frameId: 'f1', ms: 180 })
    await editor.undo()

    const before = await stage.readDraft()
    const workspace = await prepareEffectWorkspace(target)
    expect(workspace.checks?.checks.find(({ id }) => id === 'frame-count')).toMatchObject({ ok: false, amount: '1/3장' })
    expect(await stage.readDraft()).toEqual(before)
    await editor.undo()
    expect((await editor.document()).frames[0].durationMs).toBe(100)
    await editor.redo()
    await editor.redo()
    expect((await editor.document()).frames[0].durationMs).toBe(180)
  })

  it('pins the legacy effect cut marks by ID in the same edit as a move', async () => {
    const { session, ai } = await setup()
    const stage = new StageStore<PixelDocument>(ai.asset, EFFECT_FRAMES_STAGE)
    const before = await session.document()
    before.frames = ['f1', 'f2', 'f3'].map((id) => ({ id, durationMs: 100 }))
    await stage.createDraft(before, 'human')
    const editor = await EditorSession.open(session.root, ai.asset.meta.assetId, stage.stageId)
    await editor.act({ type: 'moveFrame', frameId: 'f2', toIndex: 0 })
    const moved = await editor.document()
    expect(moved.frames.map(({ id }) => id)).toEqual(['f2', 'f1', 'f3'])
    expect(effectCutMark(moved, 'f1')).toEqual({ key: true, locked: true })
    expect(effectCutMark(moved, 'f2')).toEqual({ key: false, locked: false })
    expect(effectCutMark(moved, 'f3')).toEqual({ key: true, locked: false })
    await editor.undo()
    expect(await editor.document()).toEqual(before)
    await editor.redo()
    expect(await editor.document()).toEqual(moved)
  })

  it('stores dither with a cut, undoes it in one step and clears it with a same-colour stroke', async () => {
    const { session, ai } = await setup()
    const point = { x: 5, y: 0 }
    const edit = { type: 'cells', layerId: 'body', dither: true, cells: [
      { ...point, before: null, after: GREEN },
      { x: 1, y: 1, before: DARK, after: DARK }
    ] } as const
    const original = documentHash((await ai.readDraft()).document)
    await session.act({ ...edit, cells: [...edit.cells] })
    const check = async () => (await checkPixelDocument((await ai.readDraft()).document, ai.asset))
      .some(({ x, y, check }) => x === point.x && y === point.y && check === 'stray')
    expect(await check()).toBe(false)
    expect((await session.view()).history[0].amount).toBe('1칸')
    await session.undo()
    expect(documentHash((await ai.readDraft()).document)).toBe(original)
    await session.redo()
    const view = await session.view()
    expect(view.layers[0].dither).toEqual([5, 7])
    const cells = strokeEdits({ width: view.width, height: view.height, cells: view.layers[0].cells }, [point], GREEN, { dither: view.layers[0].dither })
    expect(cells).toEqual([{ ...point, before: GREEN, after: GREEN }])
    await session.act({ type: 'cells', layerId: 'body', cells })
    expect((await session.view()).layers[0].dither).toEqual([7])
    expect(await cellsAt(session, point.x, point.y)).toBe(GREEN)
    expect(await check()).toBe(true)
    await session.undo()
    expect((await session.view()).layers[0].dither).toEqual([5, 7])
    await session.act({ type: 'setLayerVisible', layerId: 'body', visible: false })
    await expect(session.act({ ...edit, cells: [...edit.cells] })).rejects.toThrow('보이는 레이어')
  })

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

  it('sets a timeline duration in one edit and refuses the hash from before an outside edit', async () => {
    const { session, ai } = await setup()
    const before = await session.view()
    const frame = before.frames[0]
    const action = { type: 'setDuration', frameId: frame.id, ms: frame.durationMs + 30, expectedHash: before.docHash } as const
    await aiPaint(ai, 0, 0, null, RED)
    await expect(session.act(action)).rejects.toThrow('그사이 작업본이 바뀌었습니다')
    const outside = await session.view()
    expect(outside.frames[0].durationMs).toBe(frame.durationMs)
    expect(outside.history.map((row) => row.who)).toEqual(['실행 r1'])
    await session.act({ ...action, expectedHash: outside.docHash })
    const saved = await session.view()
    expect(saved.frames[0].durationMs).toBe(action.ms)
    expect(saved.history.map((row) => row.who)).toEqual(['사람', '실행 r1'])
    await session.undo()
    expect((await session.view()).docHash).toBe(outside.docHash)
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
    const addedLayerId = await session.act({ type: 'addLayer', kind: 'fx', name: '궤적' })
    let view = await session.view()
    const fx = view.layers[1]
    expect(addedLayerId).toBe(fx.id)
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
    expect(view.layers[0].lockedWhy).toContain('밑바탕')
    expect(view.layers[0].cells[0]).toBe('#96a662')
  })

  it('receives multiple underlays without changing the picture or checks, and can hide, delete and undo them', async () => {
    const { session, ai } = await setup()
    const original = await ai.readDraft()
    const ctx = { blobs: ai.asset.blobs }
    const picture = await renderFrame(original.document, ctx, 'f1', BODY_KINDS)
    const checks = await checkPixelDocument(original.document, ai.asset)
    const image = blankImage(original.document.width, original.document.height)
    setPixel(image, 0, 0, '#96a662')
    const png = encodePng(image)
    await takeUnderlay({ stage: ai, ctx, png, draftHash: documentHash(original.document), source: '칠한 곳만 다시 · 1번', runId: 'r1' })
    await expect(takeUnderlay({ stage: ai, ctx, png, draftHash: documentHash(original.document), source: '시험', runId: 'r2' })).rejects.toThrow('작업본이 바뀌었습니다')
    let draft = await ai.readDraft()
    await takeUnderlay({ stage: ai, ctx, png, draftHash: documentHash(draft.document), source: 'AI에게 다시 요청 · 2번', runId: 'r2' })
    draft = await ai.readDraft()
    expect(draft.document.layers.map((l) => l.name)).toEqual(['밑바탕 · 칠한 곳만 다시 · 1번 · 실행 r1', '밑바탕 · AI에게 다시 요청 · 2번 · 실행 r2', '몸'])
    expect(await renderFrame(draft.document, ctx, 'f1', BODY_KINDS)).toEqual(picture)
    expect(await checkPixelDocument(draft.document, ai.asset)).toEqual(checks)
    let view = await session.view()
    const top = view.layers[1]
    expect(view.history[0]).toMatchObject({ who: '실행 r2', reason: '밑바탕 · AI에게 다시 요청 · 2번 · 실행 r2 받기' })
    await session.act({ type: 'setLayerVisible', layerId: top.id, visible: false })
    expect((await session.view()).layers[1].visible).toBe(false)
    await session.act({ type: 'deleteReference', layerId: top.id })
    expect((await session.view()).layers.map((l) => l.id)).not.toContain(top.id)
    await session.undo()
    view = await session.view()
    expect(view.layers[1]).toMatchObject({ id: top.id, visible: false })
    await expect(session.act({ type: 'deleteReference', layerId: 'body' })).rejects.toThrow('밑바탕만')
  })

  it('receives an ordinary PNG without inventing an AI run', async () => {
    const { session, ai } = await setup()
    const draft = await ai.readDraft()
    const image = blankImage(draft.document.width, draft.document.height)
    setPixel(image, 0, 0, '#96a662')
    await takeUnderlay({ stage: ai, ctx: { blobs: ai.asset.blobs }, png: encodePng(image), draftHash: documentHash(draft.document), source: '그림 가져오기' })
    const view = await session.view()
    expect(view.layers[0]).toMatchObject({ kind: 'reference', name: '밑바탕 · 그림 가져오기' })
    expect(view.layers[0].cells[0]).toBe('#96a662')
    expect(view.history[0]).toMatchObject({ who: '사람', reason: '밑바탕 · 그림 가져오기 받기' })
  })

  it('shows AI 결과 for a received underlay whose run record is missing and keeps its saved name', async () => {
    const { session, ai } = await setup()
    const { document } = await ai.readDraft()
    const image = blankImage(document.width, document.height)
    const runId = '20261209125232-1234abcd'
    const source = '칠한 곳만 다시 · 3번'
    await takeUnderlay({
      stage: ai, ctx: { blobs: ai.asset.blobs }, png: encodePng(image), draftHash: documentHash(document), source, runId
    })
    expect((await session.view()).layers[0].name).toBe('AI 결과')
    expect((await ai.readDraft()).document.layers[0].name).toBe(`밑바탕 · ${source} · 실행 ${runId}`)
  })

  it('keeps a received underlay on its cut through moving, deleting and undoing the cut', async () => {
    const { session, ai } = await setup()
    await session.act({ type: 'duplicateFrame', frameId: 'f1' })
    const cut = await session.view()
    const image = blankImage(cut.width, cut.height)
    const ctx = { blobs: ai.asset.blobs }
    const readHash = async () => documentHash((await ai.readDraft()).document)
    setPixel(image, 0, 0, GREEN)
    await takeUnderlay({ stage: ai, ctx, png: encodePng(image), draftHash: await readHash(), source: '이전 밑바탕' })
    const reopen = () => EditorSession.open(session.root, session.asset.meta.assetId)
    const legacy = await reopen()
    expect((await legacy.view()).frameId).toBe('f1')
    setPixel(image, 0, 0, RED)
    await takeUnderlay({ stage: ai, ctx, png: encodePng(image), draftHash: await readHash(), source: '두 번째 컷', frameId: cut.frameId })
    const editor = await reopen()
    const referenceCells = async () => (await editor.view()).layers.filter((l) => l.kind === 'reference').map((l) => l.cells[0])
    expect((await editor.view()).frameId).toBe(cut.frameId)
    expect(await referenceCells()).toEqual([GREEN, RED])
    await editor.act({ type: 'moveFrame', frameId: 'f1', toIndex: 1 })
    expect(await referenceCells()).toEqual([GREEN, null])
    await editor.act({ type: 'selectFrame', frameId: cut.frameId })
    expect(await referenceCells()).toEqual([GREEN, RED])
    await editor.act({ type: 'deleteFrame', frameId: cut.frameId })
    expect(await referenceCells()).toEqual([GREEN, null])
    await editor.undo()
    await editor.act({ type: 'selectFrame', frameId: cut.frameId })
    expect(await referenceCells()).toEqual([GREEN, RED])
  })

  it('protects stage references while letting people delete new and legacy user references', async () => {
    const { session, ai } = await setup()
    const original = await ai.readDraft()
    const image = await ai.asset.blobs.put(encodePng(blankImage(6, 4)), 'png')
    const protectedIds = ['swatch', 'island', 'base-reference', 'design', 'previous-motion-1', `old-${randomUUID()}`]
    const stageRefs = protectedIds.map((id) => ({ id, name: id, kind: 'reference' as const, visible: false, image, x: 0, y: 0 }))
    const legacyId = randomUUID()
    const legacy = { id: legacyId, name: '이전에 깐 밑그림', kind: 'reference' as const, visible: true, image, x: 0, y: 0 }
    await ai.applyEdit({ author: 'tool:test', reason: '단계 밑그림', baseHash: documentHash(original.document), changes: [{ type: 'value', path: ['layers'], before: original.document.layers as never, after: [...stageRefs, legacy, ...original.document.layers] as never }] })
    const path = `${await tempDir()}/새 밑그림.png`
    await writeFile(path, encodePng(blankImage(6, 4)))
    await session.addReference(path)
    let view = await session.view()
    const added = view.layers.find((layer) => layer.name === '새 밑그림')
    if (!added) throw new Error('밑그림이 없습니다')
    const stored = (await ai.readDraft()).document.layers.find((layer) => layer.id === added.id)
    expect(stored).toMatchObject({ source: 'user' })
    expect(added.referenceDeleteWhy).toBeNull()
    expect(view.layers.find((layer) => layer.id === legacyId)?.referenceDeleteWhy).toBeNull()
    for (const id of protectedIds) {
      expect(view.layers.find((layer) => layer.id === id)?.referenceDeleteWhy).toContain('단계')
      await expect(session.act({ type: 'deleteReference', layerId: id })).rejects.toThrow('단계')
    }
    await session.act({ type: 'deleteReference', layerId: added.id })
    await session.act({ type: 'deleteReference', layerId: legacyId })
    view = await session.view()
    expect(view.layers.map(({ id }) => id)).toEqual([...protectedIds, 'body'])
  })

  it('puts user underlays below artwork even when stage references are above it or a cel has negative z', async () => {
    const { session, ai } = await setup()
    const original = await ai.readDraft()
    const image = blankImage(6, 4)
    setPixel(image, 4, 2, GREEN)
    const png = encodePng(image)
    const blob = await ai.asset.blobs.put(png, 'png')
    const reference = (id: string) => ({ id, name: id, kind: 'reference' as const, visible: false, image: blob, x: 0, y: 0 })
    const body = original.document.layers[0]
    if (body.kind !== 'pixel') throw new Error('그림 레이어가 없습니다')
    const lowered = { ...body, cels: { ...body.cels, f1: { ...body.cels.f1, z: -10 } } }
    const legacy = { ...reference(randomUUID()), name: '기존 밑바탕' }
    await ai.applyEdit({ author: 'tool:test', reason: '타일 레이어', baseHash: documentHash(original.document), changes: [{ type: 'value', path: ['layers'], before: original.document.layers as never, after: [reference('base-reference'), lowered, reference('swatch'), reference('island'), legacy] as never }] })
    let draft = await ai.readDraft()
    await takeUnderlay({ stage: ai, ctx: { blobs: ai.asset.blobs }, png, draftHash: documentHash(draft.document), source: '첫째' })
    draft = await ai.readDraft()
    await takeUnderlay({ stage: ai, ctx: { blobs: ai.asset.blobs }, png, draftHash: documentHash(draft.document), source: '둘째' })
    const view = await session.view()
    expect(view.layers.map(({ name }) => name)).toEqual(['base-reference', '기존 밑바탕', '밑바탕 · 첫째', '밑바탕 · 둘째', '몸', 'swatch', 'island'])
    const first = view.layers.find(({ name }) => name === '밑바탕 · 첫째')!
    const second = view.layers.find(({ name }) => name === '밑바탕 · 둘째')!
    expect(view.drawOrder.indexOf(legacy.id)).toBeLessThan(view.drawOrder.indexOf(first.id))
    expect(view.drawOrder.indexOf(first.id)).toBeLessThan(view.drawOrder.indexOf(second.id))
    expect(view.drawOrder.indexOf(second.id)).toBeLessThan(view.drawOrder.indexOf('body'))
  })

  it('widens a cut cel to hold its old picture and the new cell, keeping pixels outside the canvas', async () => {
    const { session, ai } = await setup()
    const draft = await ai.readDraft()
    // A 2×2 cel hanging one cell off the left edge: DARK at canvas (-1, 1) is outside, RED at (0, 2) inside.
    const small = blankImage(2, 2)
    setPixel(small, 0, 0, DARK)
    setPixel(small, 1, 1, RED)
    const ref = await ai.asset.blobs.put(encodePng(small), 'png')
    const layers = draft.document.layers.map((l) => (l.kind === 'pixel' ? { ...l, cels: { f1: { image: ref, x: -1, y: 1, z: 0 } } } : l))
    await ai.applyEdit({ author: 'tool:test', reason: '작은 셀', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers'], before: draft.document.layers as never, after: layers as never }] })
    await session.act({ type: 'cells', layerId: 'body', cells: [{ x: 3, y: 3, before: null, after: RED }] })
    const after = await ai.readDraft()
    const cel = after.document.layers[0].kind === 'pixel' ? after.document.layers[0].cels.f1 : undefined
    expect(cel).toMatchObject({ x: -1, y: 1 })
    const image = decodePng(await ai.asset.blobs.get(cel?.image ?? ref))
    expect([image.width, image.height, pixelAt(image, 0, 0), pixelAt(image, 1, 1), pixelAt(image, 4, 2)]).toEqual([5, 3, DARK, RED, RED])
    await session.undo()
    const undone = await ai.readDraft()
    expect(undone.document.layers[0].kind === 'pixel' && undone.document.layers[0].cels.f1).toMatchObject({ x: -1, y: 1, image: ref })
  })

  it('undoes an added palette colour, also from behind later edits', async () => {
    const { session } = await setup()
    await session.act({ type: 'addColor', color: '#ffffff' })
    await session.act({ type: 'cells', layerId: 'body', cells: [{ x: 0, y: 0, before: null, after: '#ffffff' }] })
    expect(await session.undo()).toContain('사람')
    expect(await session.undo()).toContain('팔레트에 색 추가')
    expect((await session.view()).palette).toEqual([DARK, RED, GREEN])
    await session.redo()
    expect((await session.view()).palette).toEqual([DARK, RED, GREEN, '#ffffff'])
  })

  it('draws layers in the same order as the PNG when a cel z ties with the next layer', async () => {
    const { session, ai } = await setup()
    const draft = await ai.readDraft()
    // Front layer index 1 with z −1 ties with the body (index 0, z 0) at key 0: the smaller z goes first.
    const blue = blankImage(6, 4)
    setPixel(blue, 4, 2, GREEN)
    const ref = await ai.asset.blobs.put(encodePng(blue), 'png')
    const front = { id: 'front', name: '앞', visible: true, kind: 'pixel', cels: { f1: { image: ref, x: 0, y: 0, z: -1 } } }
    await ai.applyEdit({ author: 'tool:test', reason: '앞 레이어', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['layers'], before: draft.document.layers as never, after: [...draft.document.layers, front] as never }] })
    await session.commit((await session.view()).docHash)
    const view = await session.view()
    expect(view.drawOrder).toEqual(['front', 'body'])
    // The confirmed version is drawn by the PNG renderer: the body's red is on top there too.
    expect(view.compare?.cells[2 * view.width + 4]).toBe(RED)
  })

  it('confirms a version only when the draft differs from the last one and is the draft the person saw', async () => {
    const { session, ai } = await setup()
    const seen = await session.view()
    expect(seen.commitWhy).toBeNull()
    await aiPaint(ai, 0, 0, null, RED)
    await expect(session.commit(seen.docHash)).rejects.toBeInstanceOf(ConflictError)
    expect(await ai.latestVersion()).toBeNull()
    expect(await session.commit((await session.view()).docHash)).toBe(1)
    const view = await session.view()
    expect(view.commitWhy).toContain('1판')
    expect(view.compare?.label).toBe('확정한 1판')
  })

  it('refuses to confirm while a blocking check fails and says why in words', async () => {
    const { session, ai } = await setup()
    await aiPaint(ai, 0, 0, null, RED)
    const draft = await ai.readDraft()
    const palette = draft.document.palette
    await ai.applyEdit({ author: 'tool:test', reason: '빨강을 팔레트에서 뺌', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['palette'], before: palette, after: palette.filter((c) => c !== RED) }] })
    const refused = session.commit((await session.view()).docHash)
    await expect(refused).rejects.toBeInstanceOf(ConflictError)
    await expect(refused).rejects.toThrow(`팔레트 밖 색 ${RED} (0,0) f1`)
    expect(await ai.latestVersion()).toBeNull()
  })

  it('notices a change written by another process', async () => {
    const { session, ai } = await setup()
    await session.view()
    const seen = new Promise<void>((resolve) => session.watch(resolve))
    await aiPaint(ai, 1, 0, null, RED)
    await seen
    session.close()
    // macOS may lose the signal; the file is looked at every 3 s.
  }, 8000)

  // W74 fix1: the watcher checks 150ms after draft.json changes. A person's own save that is slow to return after
  // writing the draft (a busy machine) must not show as 「다른 창이 고쳤다」; an outside write afterwards still does.
  it('does not take its own slow save for an outside change', async () => {
    const { session, ai } = await setup()
    await session.view()
    let outside = 0
    session.watch(() => { outside++ })
    const save = session.stage.saveEdit.bind(session.stage)
    session.stage.saveEdit = async (input) => {
      const saved = await save(input)
      await new Promise((resolve) => setTimeout(resolve, 400))
      return saved
    }
    await session.act({ type: 'cells', layerId: 'body', cells: [{ x: 2, y: 0, before: null, after: RED }] })
    await new Promise((resolve) => setTimeout(resolve, 400))
    expect(outside).toBe(0)
    await aiPaint(ai, 3, 0, null, RED)
    await expect.poll(() => outside, { timeout: 7000 }).toBe(1)
    session.close()
  }, 10_000)
})
