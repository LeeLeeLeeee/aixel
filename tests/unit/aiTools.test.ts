import { motionLocks } from '../../src/core/stages/motionLocks'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { RIG_TOOLS } from '../../src/shared/rig'
import { MANNEQUIN_TOOLS } from '../../src/core/ai/mannequinTools'
import { describe, expect, it, vi } from 'vitest'
import { KeyRing, type KeyPermission, type RunKey } from '../../src/core/ai/keys'
import { buildMcpServer, startAiHttpServer } from '../../src/core/ai/mcp'
import { AI_TOOLS, callTool, toolsFor, type ToolContext } from '../../src/core/ai/tools'
import { createAiDraft, openAiDraft } from '../../src/core/aiDraft'
import { tileMortarCells, tileProtectionChecks } from '../../src/core/kinds/tileProtection'
import { boundsAround } from '../../src/core/ai/view'
import { openAsset } from '../../src/core/asset'
import { importAseprite } from '../../src/core/importAseprite'
import { importPicture } from '../../src/core/importPicture'
import type { Library } from '../../src/core/library'
import type { CellsChange } from '../../src/core/methods/pixel/cells'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { addFrame } from '../../src/core/methods/pixel/frameChanges'
import { blankImage, decodePng, encodePng, pixelAt, setPixel } from '../../src/core/png'
import { COMMIT_BLOCKED, documentHash, StageStore } from '../../src/core/stage'
import { withStageLock } from '../../src/core/stageLock'
import { createKindAsset } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import type { KindFinish } from '../../src/shared/kinds'
import { writeCheckSettings } from '../../src/core/checkSettings'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

const BLUE = '#2a5a7a'

interface Setup {
  lib: Library
  assetId: string
  stage: StageStore<PixelDocument>
  keys: KeyRing
  key: RunKey
  ctx: ToolContext
}

async function setup(permission: KeyPermission = 'edit', runId = 'r1'): Promise<Setup> {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED, BLUE] })
  const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
  const keys = new KeyRing()
  const key = keys.issue({ runId, libraryRoot: lib.root, assets: [assetId], stageId: '04-touch', permission })
  return { lib, assetId, stage, keys, key, ctx: { key, isLive: () => keys.isLive(key.token) } }
}

async function hash(stage: StageStore<PixelDocument>): Promise<string> {
  return documentHash((await stage.readDraft()).document)
}

async function cell(stage: StageStore<PixelDocument>, x: number, y: number): Promise<string | null> {
  const layer = (await stage.readDraft()).document.layers[0]
  if (layer.kind !== 'pixel') throw new Error('no pixel layer')
  const cel = layer.cels.f1
  return pixelAt(decodePng(await stage.asset.blobs.get(cel.image)), x - cel.x, y - cel.y)
}

const edit = (s: Setup, baseHash: string, cells: { x: number; y: number; before: string | null; after: string | null }[]) =>
  callTool(s.ctx, 'pixel_set_cells', { layer: 'body', baseHash, reason: '시험으로 고침', cells })

describe('AI tool promises (plan 6-4)', () => {
  it('enforces motion locks on the whole bundle across successive tool calls', async () => {
    const s = await setup()
    const image = blankImage(6, 4)
    for (let x = 0; x < 3; x++) for (let y = 0; y < 3; y++) setPixel(image, x, y, DARK)
    s.key.motionLocks = motionLocks([{ id: 'body', image, bone: 'shoe' }], [{ x: 5, y: 1 }], { shoe: { x: 1, y: 3 } }, { body: [RED, DARK] })
    const base = await hash(s.stage)
    const edge = { x: 2, y: 2, before: DARK, after: RED }
    await expect(edit(s, base, [edge, { x: 4, y: 2, before: RED, after: DARK }])).rejects.toThrow('위치 잠금')
    await expect(edit(s, base, [{ x: 2, y: 3, before: null, after: DARK }])).rejects.toThrow('위치 잠금')
    await expect(edit(s, base, [{ ...edge, after: BLUE }])).rejects.toThrow('허용색')
    expect(await hash(s.stage)).toBe(base)
    await edit(s, base, [{ ...edge, y: 1, after: null }])
    const changed = await hash(s.stage)
    await expect(edit(s, changed, [{ x: 1, y: 1, before: DARK, after: null }])).rejects.toThrow('안쪽 삭제')
    await edit(s, changed, [{ x: 1, y: 1, before: DARK, after: RED }])
    expect(await cell(s.stage, 1, 1)).toBe(RED)
  })

  it('protects tile seams and mortar on writes and at acceptance, and undoes a permitted edit', async () => {
    const lib = await tempLibrary()
    const settings = { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } as const
    const { asset } = await createKindAsset({ root: lib.root, name: '벽돌 재질', request: '벽돌', gameId: null, settings })
    const image = blankImage(16, 16)
    for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, y === 8 ? '#777777' : '#7d7d7d')
    setPixel(image, 5, 4, '#5a5a5a')
    const base = pixelDocument(16, 16, ['#777777', '#7d7d7d', '#5a5a5a', RED], await asset.blobs.put(encodePng(image), 'png'))
    const runId = 'tile-protection'
    const stageId = '04-touch'
    await createAiDraft(asset, stageId, runId, base)
    const draft = openAiDraft(asset, stageId, runId)
    const keys = new KeyRing()
    const seam = { x: 0, y: 5, before: '#7d7d7d', after: RED }
    const mortar = { x: 7, y: 8, before: '#777777', after: RED }
    const allowed = { x: 5, y: 4, before: '#5a5a5a', after: RED }
    const painted = [seam, mortar, allowed].map(({ x, y }) => ({ x, y }))
    const key = keys.issue({ runId, stageId, libraryRoot: lib.root, assets: [asset.meta.assetId], permission: 'edit',
      aiDraft: draft.stageId, scope: { cells: true, painted, layerId: 'body', finish: null }, cuts: ['f1'] })
    const ctx = { key, isLive: () => keys.isLive(key.token) }
    const baseHash = await hash(draft)
    const write = (...cells: [typeof seam, ...typeof seam[]]) =>
      callTool(ctx, 'pixel_set_cells', { layer: 'body', baseHash, reason: '재질 손질', cells })
    await expect(write(allowed, seam, mortar)).rejects.toThrow('(0,5), (7,8)')
    expect(await hash(draft)).toBe(baseHash)
    await expect(write({ ...allowed, y: 5 })).rejects.toThrow('고른 칸')
    await write(allowed)
    expect(await tileProtectionChecks(asset, base, (await draft.readDraft()).document, { painted, layerId: 'body', cuts: ['f1'] })).toEqual([])
    await callTool(ctx, 'pixel_undo', { baseHash: await hash(draft) })
    expect(await hash(draft)).toBe(baseHash)
    const protectedEdit: CellsChange = { type: 'cells', frameId: 'f1', layerId: 'body', cells: [seam, mortar] }
    await draft.applyEdit({ author: 'human', baseHash, changes: [protectedEdit] })
    expect(await tileProtectionChecks(asset, base, (await draft.readDraft()).document, { painted })).toMatchObject([
      { id: 'tileProtected', level: 'block', frameId: 'f1', cellCount: 2, cells: [painted[0], painted[1]] }
    ])

    const savedMortar = tileMortarCells(settings, image)
    expect(savedMortar).toContain(8 * 16 + 7)
    expect(savedMortar).not.toContain(4 * 16 + 5)
    // Once a line is pinned, it stays protected even if the surrounding colours remove its contrast.
    setPixel(image, 7, 8, '#7d7d7d')
    expect(tileMortarCells(settings, image)).not.toContain(8 * 16 + 7)
    const pinned = pixelDocument(16, 16, base.palette, await asset.blobs.put(encodePng(image), 'png'))
    pinned.tileMortar = { f1: savedMortar }
    const pinnedRunId = 'tile-mortar-pinned'
    await createAiDraft(asset, stageId, pinnedRunId, pinned)
    const pinnedDraft = openAiDraft(asset, stageId, pinnedRunId)
    const saved = await pinnedDraft.readDraft()
    expect(saved.document.tileMortar).toEqual(pinned.tileMortar)
    const pinnedEdit: CellsChange = { ...protectedEdit, cells: [{ ...mortar, before: '#7d7d7d' }] }
    await pinnedDraft.applyEdit({ author: 'human', baseHash: documentHash(saved.document), changes: [pinnedEdit] })
    expect(await tileProtectionChecks(asset, saved.document, (await pinnedDraft.readDraft()).document, { painted })).toMatchObject([
      { id: 'tileProtected', cellCount: 1, cells: [painted[1]] }
    ])
  })

  it('applies row spans in one edit and rejects overlapping or out-of-bounds spans', async () => {
    const s = await setup()
    const base = await hash(s.stage)
    const spans = (baseHash: string, ...rows: Array<{ x: number; y: number; length: number; color: string | null }>) =>
      callTool(s.ctx, 'pixel_set_cells', { layer: 'body', baseHash, reason: '줄 단위로 고침', spans: rows })
    const first = { x: 0, y: 0, length: 3, color: RED }
    await expect(spans(base, first, { ...first, x: 1 })).rejects.toThrow('같은 칸')
    await expect(spans(base, first, { ...first, x: 1_000 })).rejects.toThrow('캔버스 밖')
    expect(await hash(s.stage)).toBe(base)
    await spans(base, first, { x: 1, y: 1, length: 1, color: null })
    expect(await Promise.all([cell(s.stage, 0, 0), cell(s.stage, 1, 0), cell(s.stage, 2, 0), cell(s.stage, 1, 1)]))
      .toEqual([RED, RED, RED, null])
    expect((await s.stage.readDraft()).history.done).toHaveLength(1)
    await expect(spans(base, first)).rejects.toThrow('그사이 작업본이 바뀌었습니다')
  })

  it('1. refuses the whole call when any before colour differs', async () => {
    const s = await setup()
    const base = await hash(s.stage)
    await expect(
      edit(s, base, [
        { x: 0, y: 0, before: null, after: RED },
        { x: 1, y: 1, before: RED, after: BLUE } // really DARK
      ])
    ).rejects.toThrow('before와 달라')
    expect(await cell(s.stage, 0, 0)).toBeNull()
    expect(await hash(s.stage)).toBe(base)
  })

  it('2. refuses an edit made on an old document hash', async () => {
    const s = await setup()
    const base = await hash(s.stage)
    await edit(s, base, [{ x: 0, y: 0, before: null, after: RED }])
    // A person (or another run) edits other cells; the AI still holds the old hash.
    await expect(edit(s, base, [{ x: 5, y: 3, before: null, after: RED }])).rejects.toThrow('그사이 작업본이 바뀌었습니다')
    expect(await cell(s.stage, 5, 3)).toBeNull()
  })

  it('3. applies all cells or none (one off-palette colour stops the rest)', async () => {
    const s = await setup()
    const base = await hash(s.stage)
    await expect(
      edit(s, base, [
        { x: 0, y: 0, before: null, after: RED },
        { x: 0, y: 1, before: null, after: '#123456' }
      ])
    ).rejects.toThrow('팔레트 밖 색')
    expect(await cell(s.stage, 0, 0)).toBeNull()
    expect((await s.stage.readDraft()).history.done).toEqual([])
  })

  it('4. keeps the state before and undoes the run’s own edit, but not someone else’s', async () => {
    const s = await setup()
    const base = await hash(s.stage)
    const out = await edit(s, base, [{ x: 0, y: 0, before: null, after: RED }])
    const afterHash = /새 문서 해시\(다음 편집의 baseHash\): (\w+)/.exec(out.text)?.[1]
    expect(afterHash).toBe(await hash(s.stage))
    const undone = await callTool(s.ctx, 'pixel_undo', { baseHash: afterHash })
    expect(undone.text).toContain('되돌렸습니다')
    expect(await hash(s.stage)).toBe(base)
    expect(await cell(s.stage, 0, 0)).toBeNull()
    // A person's edit is newest now: the run may not undo it.
    const humanCell: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 5, y: 0, before: null, after: DARK }] }
    await s.stage.applyEdit({ author: 'human', baseHash: base, changes: [humanCell] })
    await expect(callTool(s.ctx, 'pixel_undo', { baseHash: await hash(s.stage) })).rejects.toThrow('이 실행의 편집만 되돌립니다')
    expect(await cell(s.stage, 5, 0)).toBe(DARK)
  })

  it('blocks cells, durations and undoing a cell edit with a finish-only key', async () => {
    const s = await setup()
    await edit(s, await hash(s.stage), [{ x: 0, y: 0, before: null, after: RED }])
    const before = await s.stage.readDraft()
    const baseHash = documentHash(before.document)
    const key = s.keys.issue({ ...s.key, scope: { cells: false, finish: { kind: 'grip' } } })
    const ctx = { key, isLive: () => s.keys.isLive(key.token) }
    await expect(edit({ ...s, ctx }, baseHash, [{ x: 0, y: 0, before: RED, after: DARK }])).rejects.toThrow('그림 칸을 바꿀 수 없습니다')
    await expect(callTool(ctx, 'pixel_set_durations', { baseHash, durations: { f1: 80 }, reason: '시험' })).rejects.toThrow('컷 시간을 바꿀 수 없습니다')
    await expect(callTool(ctx, 'pixel_undo', { baseHash })).rejects.toThrow('그림 편집을 되돌릴 수 없습니다')
    expect(await s.stage.readDraft()).toEqual(before)
  })

  it('saves item grip and anchor together and still accepts an older grip-only before value', async () => {
    const { lib, assetId } = await setup()
    const aiDraft = '05-item/ai/r1'
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), aiDraft)
    const before: KindFinish = { kind: 'item', grip: { x: 2, y: 3 } }
    const document = { ...pixelDocument(16, 16, [DARK]), finish: before }
    await stage.createDraft(document, 'run:r1')
    const keys = new KeyRing()
    const key = keys.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId: '05-item', aiDraft,
      permission: 'edit', scope: { cells: false, finish: { kind: 'grip' } } })
    const ctx = { key, isLive: () => keys.isLive(key.token) }
    const write = (after: KindFinish) =>
      callTool(ctx, 'finish_set', { before, after, baseHash: documentHash(document), reason: '시험' })
    await expect(write({ ...before, grip: { x: 3, y: 3 } })).rejects.toThrow('모두 넣어 주세요')
    await expect(write({ ...before, anchor: { x: 8, y: 17 } })).rejects.toThrow('기준점')
    expect((await stage.readDraft()).document).toEqual(document)

    const after = { ...before, grip: { x: 3, y: 3 }, anchor: { x: 8, y: 16 } }
    await write(after)
    expect((await stage.readDraft()).document.finish).toEqual(after)
    expect((await callTool(ctx, 'finish_read', {})).text).toContain(JSON.stringify(after))
  })

  it('blocks stale finish edits, changes to other poses and frame reassignment before saving', async () => {
    const { lib, assetId } = await setup()
    const aiDraft = '06-poses/ai/r1'
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), aiDraft)
    const doc = pixelDocument(16, 16, [DARK])
    doc.frames = ['f1', 'f2', 'f3', 'f4'].map((id) => ({ id, durationMs: 100 }))
    const pose = (frameId: string) => ({ frameId, grip: null, tip: null })
    const before: Extract<KindFinish, { kind: 'poses' }> = {
      kind: 'poses', poses: { held: pose('f1'), raised: pose('f2'), swing_a: pose('f3'), swing_b: pose('f4') }
    }
    await stage.createDraft({ ...doc, finish: before }, 'run:r1')
    const saveEdit = vi.spyOn(StageStore.prototype, 'saveEdit')
    try {
      const keys = new KeyRing()
      const key = keys.issue({ runId: 'r1', libraryRoot: lib.root, assets: [assetId], stageId: '06-poses', aiDraft,
        permission: 'edit', scope: { cells: false, finish: { kind: 'poses', poses: ['held'] } } })
      const ctx = { key, isLive: () => keys.isLive(key.token) }
      const baseHash = documentHash({ ...doc, finish: before })
      const after = structuredClone(before)
      after.poses.held.grip = { x: 2, y: 3 }
      const write = (change: Record<string, unknown>) => callTool(ctx, 'finish_set', { before, after, baseHash, reason: '시험', ...change })
      await expect(write({ baseHash: 'old-hash' })).rejects.toThrow('작업본이 바뀌었습니다')
      await expect(write({ before: after })).rejects.toThrow('작업본이 바뀌었습니다')
      const outside = structuredClone(before)
      outside.poses.raised.tip = { x: 5, y: 6 }
      await expect(write({ after: outside })).rejects.toThrow('실행의 범위가 아닙니다')
      const reassigned = structuredClone(after)
      reassigned.poses.held.frameId = 'f2'
      await expect(write({ after: reassigned })).rejects.toThrow('자세의 컷은 바꿀 수 없습니다')
      expect(saveEdit).not.toHaveBeenCalled()
    } finally {
      saveEdit.mockRestore()
    }
  })

  it('enforces the effect duration limit without changing the draft on refusal', async () => {
    const lib = await tempLibrary()
    const { asset } = await createKindAsset({ root: lib.root, name: '불꽃', request: '불꽃', gameId: null,
      settings: { kind: 'effect', effect: { frameWidth: 16, frameHeight: 16, frameCount: 2, durationMs: 80, loop: true } } })
    const stage = new StageStore<PixelDocument>(asset, '04-frames')
    const doc = pixelDocument(16, 16, [DARK])
    doc.frames.push({ id: 'f2', durationMs: 80 })
    await stage.createDraft(doc, 'human')
    const key = new KeyRing().issue({ runId: 'r1', libraryRoot: lib.root, assets: [asset.meta.assetId], stageId: '04-frames',
      permission: 'edit', cuts: ['f2'], scope: { cells: true, finish: null } })
    const ctx = { key, isLive: () => true }
    const base = await stage.readDraft()
    const baseHash = documentHash(base.document)
    const change = (ms: number) => callTool(ctx, 'pixel_set_durations', { baseHash, durations: { f2: ms }, reason: '시험' })
    await expect(change(19)).rejects.toThrow('20–60000ms')
    expect(await stage.readDraft()).toEqual(base)
    await change(20)
    expect((await stage.readDraft()).document.frames[1].durationMs).toBe(20)
  })

  it('5. answers an edit with the changed frame before and after', async () => {
    const s = await setup()
    const out = await edit(s, await hash(s.stage), [{ x: 0, y: 0, before: null, after: RED }])
    expect(out.images).toHaveLength(1)
    const image = decodePng(out.images[0].png)
    const scale = image.height / 4
    expect(image.width).toBe(6 * scale * 2 + scale * 2)
    // Left (before) top-left cell is backdrop grey; right (after) top-left cell is red.
    expect(pixelAt(image, 0, 0)).not.toBe(RED)
    expect(pixelAt(image, 6 * scale + scale * 2, 0)).toBe(RED)
  })

  it('5. adds a close-up when the change is small next to the canvas', async () => {
    const lib = await tempLibrary()
    const big = blankImage(40, 30)
    setPixel(big, 20, 15, DARK)
    const path = join(await tempDir(), 'big.png')
    await writeFile(path, encodePng(big))
    const { assetId } = await importPicture(lib, path, { name: '큰 것', palette: [DARK, RED] })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const key = new KeyRing().issue({ runId: 'r', libraryRoot: lib.root, assets: [assetId], stageId: '04-touch', permission: 'edit' })
    const out = await callTool({ key, isLive: () => true }, 'pixel_set_cells', { layer: 'body', baseHash: await hash(stage), reason: '한 칸', cells: [{ x: 21, y: 15, before: null, after: RED }] })
    expect(out.images.map((i) => i.label)).toEqual(['전후', '바뀐 곳 확대 x 17–25, y 11–19'])
    const close = decodePng(out.images[1].png)
    const s = close.height / 9
    // Right half (after) shows the new red cell at (21,15) → local (4,4).
    expect(pixelAt(close, 9 * s + s + 4 * s, 4 * s)).toBe(RED)
    expect(pixelAt(close, 4 * s, 4 * s)).not.toBe(RED)
    if (process.env.AIXEL_SHOT_DIR) await writeFile(join(process.env.AIXEL_SHOT_DIR, 'closeup.png'), out.images[1].png)
  })

  it('6. reads both an enlarged picture and a cell-colour text grid', async () => {
    const s = await setup()
    const out = await callTool(s.ctx, 'pixel_read', {})
    expect(out.text).toContain(`문서 해시(baseHash): ${await hash(s.stage)}`)
    expect(out.text).toContain(`a=${DARK} b=${RED} c=${BLUE} .=투명`)
    const rows = out.text.split('\n').filter((l) => /^\d /.test(l))
    expect(rows).toEqual(['0 ......', '1 .aa...', '2 .aa.b.', '3 ......'])
    expect(out.images.map((i) => i.label)).toEqual(['합친 그림 f1 ×16', '레이어 body ×16'])
    expect(decodePng(out.images[1].png).width).toBe(6 * 16)
    const region = await callTool(s.ctx, 'pixel_read', { region: { x: 4, y: 2, width: 2, height: 2 } })
    expect(region.text.split('\n').filter((l) => /^\d /.test(l))).toEqual(['2 b.', '3 ..'])
  })

  it('7. refuses off-palette colours, copies only inside the asset and canvas, and never writes a confirmed version', async () => {
    const s = await setup()
    await expect(callTool(s.ctx, 'pixel_fill', { layer: 'body', baseHash: await hash(s.stage), reason: '채움', x: 0, y: 0, color: '#ffffff' })).rejects.toThrow('팔레트 밖 색')
    const v1 = await s.stage.commitVersion('human')
    const v1Bytes = await readFile(join(s.stage.dir, 'versions', 'v1.json'), 'utf8')
    // Copy the confirmed v1 dark block to the right; v1 itself stays as it was.
    const out = await callTool(s.ctx, 'pixel_copy_region', {
      layer: 'body',
      baseHash: await hash(s.stage),
      reason: '왼쪽 덩어리를 오른쪽에 복사',
      source: { layer: 'body', version: v1.version },
      rect: { x: 1, y: 1, width: 2, height: 2 },
      to: { x: 3, y: 0 }
    })
    expect(out.text).toContain('고쳤습니다: 4칸')
    expect(await cell(s.stage, 3, 0)).toBe(DARK)
    expect(await readFile(join(s.stage.dir, 'versions', 'v1.json'), 'utf8')).toBe(v1Bytes)
    expect(await s.stage.listVersions()).toEqual([1])
    await expect(
      callTool(s.ctx, 'pixel_copy_region', { layer: 'body', baseHash: await hash(s.stage), reason: '밖으로', source: { layer: 'body' }, rect: { x: 0, y: 0, width: 2, height: 2 }, to: { x: 5, y: 0 } })
    ).rejects.toThrow('캔버스')
    await expect(
      callTool(s.ctx, 'pixel_copy_region', { asset: 'other-asset', layer: 'body', baseHash: 'x', reason: '남의 것', source: { layer: 'body' }, rect: { x: 0, y: 0, width: 1, height: 1 }, to: { x: 0, y: 0 } })
    ).rejects.toThrow('열쇠 밖 에셋')
    // There is no tool that confirms, writes files or runs commands.
    expect(AI_TOOLS.map((t) => t.name).filter((n) => /commit|confirm|write|shell|exec|script/.test(n))).toEqual([])
  })

  it('8. opens only the fixed tools, only for the key’s assets, and stops a cut key', async () => {
    const s = await setup()
    expect(AI_TOOLS.map((t) => t.name)).toEqual([
      'pixel_read',
      'pixel_set_cells',
      'pixel_replace_color',
      'pixel_fill',
      'pixel_copy_region',
      'pixel_set_durations',
      'pixel_undo',
      'pixel_checks',
      'pixel_preview',
      ...RIG_TOOLS,
      'finish_read',
      'finish_set',
      ...MANNEQUIN_TOOLS
    ])
    expect(toolsFor(s.key).map((t) => t.name)).not.toContain('finish_set')
    // M10c: the 모형 tools are offered only on a 모형 key.
    expect(toolsFor(s.key).some((t) => t.name.startsWith('mannequin_'))).toBe(false)
    expect(toolsFor(s.key).map((t) => t.name)).not.toContain('finish_read')
    await expect(callTool(s.ctx, 'run_shell', { command: 'ls' })).rejects.toThrow('없는 도구')
    // Another asset in the same library is outside this key.
    const other = await importPicture(s.lib, await writeSamplePng(await tempDir()), { name: '다른 것', palette: [DARK, RED] })
    await expect(callTool(s.ctx, 'pixel_read', { asset: other.assetId })).rejects.toThrow('열쇠 밖 에셋')
    // A read key cannot see or call the editing tools.
    const read = s.keys.issue({ ...s.key, runId: 'reader', permission: 'read' })
    expect(toolsFor(read).map((t) => t.name)).toEqual(['pixel_read', 'pixel_checks', 'pixel_preview', 'rig_read', 'rig_where', 'rig_checks'])
    await expect(callTool({ key: read, isLive: () => true }, 'pixel_set_cells', {})).rejects.toThrow('없는 도구')
    // Cutting the key stops the next call before it writes.
    const base = await hash(s.stage)
    await s.keys.revoke(s.key.token)
    await expect(edit(s, base, [{ x: 0, y: 0, before: null, after: RED }])).rejects.toThrow('끊긴 열쇠')
    expect(await hash(s.stage)).toBe(base)
  })
})

describe('AI tools: colour change, fill, checks, preview', () => {
  it('replaces a colour inside a rectangle and fills a connected area', async () => {
    const s = await setup()
    const out = await callTool(s.ctx, 'pixel_replace_color', { layer: 'body', baseHash: await hash(s.stage), reason: '왼쪽 위만 파랑', from: DARK, to: BLUE, rect: { x: 0, y: 0, width: 2, height: 2 } })
    expect(out.text).toContain('고쳤습니다: 1칸')
    expect(await cell(s.stage, 1, 1)).toBe(BLUE)
    expect(await cell(s.stage, 2, 2)).toBe(DARK)
    const filled = await callTool(s.ctx, 'pixel_fill', { layer: 'body', baseHash: await hash(s.stage), reason: '덩어리를 빨강으로', x: 2, y: 1, color: RED })
    expect(filled.text).toContain('고쳤습니다: 3칸')
    expect(await cell(s.stage, 1, 1)).toBe(BLUE)
    expect(await cell(s.stage, 1, 2)).toBe(RED)
  })

  it('reads check places and previews flipped without changing the document', async () => {
    const s = await setup()
    const checks = await callTool(s.ctx, 'pixel_checks', {})
    expect(checks.text).toContain('알림 stray f1 (4,2)')
    expect(checks.blocking).toBe(false)
    // M19a 리뷰 중간 2: with the stray check off the answer says it was not run, not only 「문제 없음」.
    await writeCheckSettings(s.stage.asset, ['stray'])
    const off = await callTool(s.ctx, 'pixel_checks', {})
    expect(off.text).toBe('찾은 문제가 없습니다\n꺼 둔 검사: 외톨이 점(사용자가 꺼 두어 검사하지 않았습니다)')
    await writeCheckSettings(s.stage.asset, [])
    const base = await hash(s.stage)
    const preview = await callTool(s.ctx, 'pixel_preview', { flip: true, scale: 1, background: 'transparent' })
    const image = decodePng(preview.images[1].png)
    expect(pixelAt(image, 1, 2)).toBe(RED) // (4,2) seen mirrored at (1,2)
    expect(await hash(s.stage)).toBe(base)
  })

  it('needs a reason for every AI edit', async () => {
    const s = await setup()
    await expect(callTool(s.ctx, 'pixel_set_cells', { layer: 'body', baseHash: await hash(s.stage), reason: '  ', cells: [{ x: 0, y: 0, before: null, after: RED }] })).rejects.toThrow()
    const ok = await edit(s, await hash(s.stage), [{ x: 0, y: 0, before: null, after: RED }])
    const id = /편집 ID (\S+)/.exec(ok.text)?.[1] ?? ''
    const bundle = await s.stage.readEdit(id)
    expect(bundle.author).toBe('run:r1')
    expect(bundle.reason).toBe('시험으로 고침')
  })
})

describe('MCP server', () => {
  it('lists and runs tools over MCP with text and image results', async () => {
    const s = await setup()
    const server = buildMcpServer(s.ctx)
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(a)
    const client = new Client({ name: 'test', version: '0' })
    await client.connect(b)
    const listed = await client.listTools()
    expect(listed.tools.map((t) => t.name)).toContain('pixel_set_cells')
    const result = await client.callTool({ name: 'pixel_read', arguments: {} })
    const content = result.content as { type: string }[]
    expect(content.map((c) => c.type)).toEqual(['text', 'text', 'image', 'text', 'image'])
    const refused = await client.callTool({ name: 'pixel_set_cells', arguments: { layer: 'body', baseHash: 'old', reason: '옛 해시', cells: [{ x: 0, y: 0, before: null, after: RED }] } })
    expect(refused.isError).toBe(true)
    await client.close()
  })

  it('serves only on 127.0.0.1 with a live key, and refuses a cut key', async () => {
    const s = await setup()
    const http = await startAiHttpServer(s.keys)
    try {
      expect(http.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
      const noKey = await fetch(http.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
      expect(noKey.status).toBe(401)
      const fromPage = await fetch(http.url, { method: 'POST', headers: { origin: 'http://evil.example', authorization: `Bearer ${s.key.token}` }, body: '{}' })
      expect(fromPage.status).toBe(403)

      const client = new Client({ name: 'test', version: '0' })
      await client.connect(new StreamableHTTPClientTransport(new URL(http.url), { requestInit: { headers: { authorization: `Bearer ${s.key.token}` } } }))
      const base = await hash(s.stage)
      const done = await client.callTool({ name: 'pixel_set_cells', arguments: { layer: 'body', baseHash: base, reason: 'HTTP로 고침', cells: [{ x: 0, y: 0, before: null, after: RED }] } })
      expect(done.isError).toBeFalsy()
      expect(await cell(s.stage, 0, 0)).toBe(RED)
      await s.keys.revoke(s.key.token)
      await expect(client.callTool({ name: 'pixel_read', arguments: {} })).rejects.toThrow()
      await client.close().catch(() => undefined)
    } finally {
      await http.close()
    }
    // Nothing but draft.json, edits and blobs changed; no stray files.
    expect((await readdir(s.stage.dir)).sort()).toEqual(['draft.json', 'edits'])
  })
})

const humanPaint = async (s: Setup, x: number, y: number, color: string): Promise<void> => {
  const change: CellsChange = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x, y, before: await cell(s.stage, x, y), after: color }] }
  await s.stage.applyEdit({ author: 'human', baseHash: await hash(s.stage), changes: [change] })
}

describe('review fixes: checks under the stage lock', () => {
  it('does not undo a person’s edit saved after the undo checked the newest edit', async () => {
    const s = await setup()
    const out = await edit(s, await hash(s.stage), [{ x: 0, y: 0, before: null, after: RED }])
    const afterAi = /새 문서 해시\(다음 편집의 baseHash\): (\S+)/.exec(out.text)?.[1] ?? ''
    // The person saves between the tool's own checks and the store's undo.
    const racing: ToolContext = { ...s.ctx, track: async (work) => (await humanPaint(s, 1, 0, BLUE), work()) }
    await expect(callTool(racing, 'pixel_undo', { baseHash: afterAi })).rejects.toThrow('그사이 작업본이 바뀌었습니다')
    expect(await cell(s.stage, 1, 0)).toBe(BLUE)
    expect(await cell(s.stage, 0, 0)).toBe(RED)
    // The store refuses on id and author too, not only on the hash.
    const draft = await s.stage.readDraft()
    const humanId = draft.history.done.at(-1) ?? ''
    await expect(s.stage.undoEdit({ id: humanId, author: 'run:r1', baseHash: documentHash(draft.document) })).rejects.toThrow('되돌리지 않았습니다')
    expect(await cell(s.stage, 1, 0)).toBe(BLUE)
  })

  it('writes nothing when the key is cut off while the call waits for the stage lock', async () => {
    const s = await setup()
    const base = await hash(s.stage)
    let reached: () => void = () => undefined
    const waiting = new Promise<void>((resolve) => (reached = resolve))
    const ctx: ToolContext = {
      key: s.key,
      isLive: () => s.keys.isLive(s.key.token),
      track: (work) => s.keys.track(s.key.token, () => (reached(), work()))
    }
    let call: Promise<unknown> = Promise.resolve()
    let revoked = false
    await withStageLock(join(s.stage.dir, '.lock'), async () => {
      call = edit({ ...s, ctx }, base, [{ x: 0, y: 0, before: null, after: RED }])
      call.catch(() => undefined)
      await waiting
      void s.keys.revoke(s.key.token).then(() => (revoked = true))
      await new Promise((r) => setTimeout(r, 80))
      expect(revoked).toBe(false) // the cut-off waits for the save under way
    })
    await expect(call).rejects.toThrow('끊긴 열쇠')
    await new Promise((r) => setTimeout(r, 0))
    expect(revoked).toBe(true)
    expect(await hash(s.stage)).toBe(base)
    expect(await readdir(join(s.stage.dir, 'edits')).catch(() => [])).toEqual([])
  })

  it('draws the answer from the document as saved, not a later writer’s', async () => {
    const s = await setup()
    const late: ToolContext = { ...s.ctx, track: async (work) => { const saved = await work(); await humanPaint(s, 1, 0, BLUE); return saved } }
    const out = await callTool(late, 'pixel_set_cells', { layer: 'body', baseHash: await hash(s.stage), reason: '한 칸', scale: 1, cells: [{ x: 0, y: 0, before: null, after: RED }] })
    const pair = decodePng(out.images[0].png)
    const right = 6 + 2 // the sample is 6 wide, the gap is scale × 2
    expect(pixelAt(pair, right + 0, 0)).toBe(RED)
    expect(pixelAt(pair, right + 1, 0)).not.toBe(BLUE)
    expect(await cell(s.stage, 1, 0)).toBe(BLUE)
  })

  it('works out the close-up box of a very large change without spreading arguments', () => {
    const cells = Array.from({ length: 1_000_000 }, (_, i) => ({ x: i % 1000, y: Math.floor(i / 1000) }))
    expect(boundsAround(cells, 4, 1000, 1000)).toEqual({ x: 0, y: 0, width: 1000, height: 1000 })
  })

  it('refuses a stale baseHash even when nothing would change', async () => {
    const s = await setup()
    const old = await hash(s.stage)
    await edit(s, old, [{ x: 0, y: 0, before: null, after: RED }])
    await expect(callTool(s.ctx, 'pixel_replace_color', { layer: 'body', baseHash: old, reason: '없는 색', from: BLUE, to: RED })).rejects.toThrow('그사이 작업본이 바뀌었습니다')
    await expect(callTool(s.ctx, 'pixel_fill', { layer: 'body', baseHash: old, reason: '같은 색', x: 0, y: 0, color: RED })).rejects.toThrow('그사이 작업본이 바뀌었습니다')
  })

  it('stops a confirm while a blocking check fails', async () => {
    const s = await setup()
    await edit(s, await hash(s.stage), [{ x: 0, y: 0, before: null, after: RED }])
    const draft = await s.stage.readDraft()
    const palette = draft.document.palette
    await s.stage.applyEdit({ author: 'tool:test', reason: '빨강을 팔레트에서 뺌', baseHash: documentHash(draft.document), changes: [{ type: 'value', path: ['palette'], before: palette, after: palette.filter((c) => c !== RED) }] })
    await expect(s.stage.commitVersion('human')).rejects.toThrow(COMMIT_BLOCKED)
    expect(await s.stage.listVersions()).toEqual([])
  })

  it('reads a grid by default on a document with several editable layers (document v2 from Aseprite)', async () => {
    const lib = await tempLibrary()
    const { assetId } = await importAseprite(lib, join(__dirname, '../fixtures/m1-pixel.aseprite'), { name: '여러 레이어' })
    const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), '04-touch')
    const key = new KeyRing().issue({ runId: 'r', libraryRoot: lib.root, assets: [assetId], stageId: '04-touch', permission: 'edit' })
    const ctx: ToolContext = { key, isLive: () => true }
    const doc = (await stage.readDraft()).document
    expect(doc.schemaVersion).toBe(3)
    const read = await callTool(ctx, 'pixel_read', {})
    expect(read.text).toContain('칸 격자: 레이어')
    expect(read.text).toContain('layer를 비워')
    // Edit and undo on the v2 document; tags stay as they were.
    const layer = /칸 격자: 레이어 (\S+)/.exec(read.text)?.[1] ?? ''
    const base = documentHash(doc)
    const out = await callTool(ctx, 'pixel_fill', { layer, baseHash: base, reason: 'v2 채우기', x: 0, y: 0, color: doc.palette[1] })
    const next = /새 문서 해시\(다음 편집의 baseHash\): (\S+)/.exec(out.text)?.[1] ?? ''
    expect((await stage.readDraft()).document.tags).toEqual(doc.tags)
    await callTool(ctx, 'pixel_undo', { baseHash: next })
    expect(documentHash((await stage.readDraft()).document)).toBe(base)
  })

  it('tells the AI plainly when two saves race on the same baseHash', async () => {
    const s = await setup()
    const server = buildMcpServer(s.ctx)
    const [a, b] = InMemoryTransport.createLinkedPair()
    await server.connect(a)
    const client = new Client({ name: 'test', version: '0' })
    await client.connect(b)
    const base = await hash(s.stage)
    const call = (x: number) => client.callTool({ name: 'pixel_set_cells', arguments: { layer: 'body', baseHash: base, reason: '경쟁', cells: [{ x, y: 0, before: null, after: RED }] } })
    const results = await Promise.all([call(0), call(1)])
    const refused = results.filter((r) => r.isError)
    expect(refused).toHaveLength(1)
    const text = (refused[0].content as { text: string }[])[0].text
    expect(text).toContain('그사이 작업본이 바뀌었습니다')
    expect(text).toContain('pixel_read로 다시 읽고')
    await client.close()
  })

  it('keeps a run with chosen cuts to those cuts and changes cut times in one call', async () => {
    const s = await setup()
    const doc = (await s.stage.readDraft()).document
    const added = addFrame(doc, { durationMs: 120 })
    await s.stage.applyEdit({ author: 'human', baseHash: documentHash(doc), changes: added.changes })
    const cut = s.keys.issue({ ...s.key, runId: 'r-cuts', cuts: [added.frameId] })
    const ctx: ToolContext = { key: cut, isLive: () => s.keys.isLive(cut.token) }
    const base = await hash(s.stage)
    const read = await callTool(ctx, 'pixel_read', {})
    expect(read.text).toContain(`2. ${added.frameId} · 120ms`)
    expect(read.text).toContain('다른 컷은 잠겨 있습니다')
    await expect(callTool(ctx, 'pixel_set_cells', { layer: 'body', frame: 'f1', baseHash: base, reason: '잠긴 컷', cells: [{ x: 0, y: 0, before: null, after: RED }] })).rejects.toThrow('잠겨 있습니다')
    await expect(callTool(ctx, 'pixel_set_durations', { durations: { f1: 50 }, baseHash: base, reason: '잠긴 컷' })).rejects.toThrow('잠겨 있습니다')
    // Frame left out: the first cut the key allows.
    const painted = await callTool(ctx, 'pixel_set_cells', { layer: 'body', baseHash: base, reason: '정한 컷', cells: [{ x: 0, y: 0, before: null, after: RED }] })
    expect(painted.text).toContain(`프레임 ${added.frameId}`)
    await expect(callTool(ctx, 'pixel_set_durations', { durations: { [added.frameId]: 0 }, baseHash: await hash(s.stage), reason: '너무 짧음' })).rejects.toThrow('컷 시간')
    const timed = await callTool(ctx, 'pixel_set_durations', { durations: { [added.frameId]: 90 }, baseHash: await hash(s.stage), reason: '조금 빠르게' })
    expect(timed.text).toContain('120ms → 90ms')
    expect((await s.stage.readDraft()).document.frames.map((f) => f.durationMs)).toEqual([100, 90])
    expect(() => s.keys.issue({ ...s.key, runId: 'r-none', cuts: [] })).toThrow('고칠 컷')
  })
})
