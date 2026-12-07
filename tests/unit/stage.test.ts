import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { importPicture } from '../../src/core/importPicture'
import type { Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng, pixelAt } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

async function setup(hooks?: ConstructorParameters<typeof StageStore>[2]): Promise<{ lib: Library; stage: StageStore<PixelDocument> }> {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  return { lib, stage: new StageStore<PixelDocument>(asset, '04-touch', hooks) }
}

async function cellColor(stage: StageStore<PixelDocument>, x: number, y: number): Promise<string | null> {
  const draft = await stage.readDraft()
  const cel = draft.document.layers[0].kind === 'pixel' ? draft.document.layers[0].cels.f1 : undefined
  if (!cel) throw new Error('no cel')
  return pixelAt(decodePng(await stage.asset.blobs.get(cel.image)), x, y)
}

const paintRed = (x: number, y: number, before: string | null) => ({ type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x, y, before, after: RED }] })

describe('stage store', () => {
  it('keeps the old draft when the app stops before draft.json is renamed', async () => {
    let stopNext = false
    const { stage } = await setup({
      beforeRename: () => {
        if (stopNext) throw new Error('앱이 꺼짐')
      }
    })
    const before = await stage.readDraft()
    stopNext = true
    await expect(stage.applyEdit({ author: 'human', baseHash: documentHash(before.document), changes: [paintRed(0, 0, null)] })).rejects.toThrow('앱이 꺼짐')
    const after = await stage.readDraft()
    expect(after).toEqual(before)
    expect(await cellColor(stage, 0, 0)).toBeNull()
    // No half-written draft is left next to it.
    expect((await readdir(stage.dir)).filter((n) => n.includes('.tmp-'))).toEqual([])
  })

  it('records who, when, why and hashes, then undoes and redoes newest first', async () => {
    const { stage } = await setup()
    const start = await stage.readDraft()
    const first = await stage.applyEdit({ author: 'human', baseHash: documentHash(start.document), changes: [paintRed(0, 0, null)] })
    const mid = await stage.readDraft()
    const second = await stage.applyEdit({ author: 'run:r1', reason: '눈 색을 살림', baseHash: documentHash(mid.document), changes: [paintRed(1, 1, DARK)] })
    expect(first?.reason).toBe('손으로 고침')
    expect(second?.author).toBe('run:r1')
    expect(second?.beforeHash).toBe(documentHash(mid.document))
    const saved = JSON.parse(await readFile(join(stage.dir, 'edits', `${second?.id}.json`), 'utf8')) as { changes: { cells: unknown[]; celBefore: unknown }[] }
    expect(saved.changes[0].cells).toEqual([{ x: 1, y: 1, before: DARK, after: RED }])
    expect(saved.changes[0].celBefore).not.toBeNull()

    expect((await stage.undo())?.id).toBe(second?.id)
    expect(await cellColor(stage, 1, 1)).toBe(DARK)
    expect(documentHash((await stage.readDraft()).document)).toBe(documentHash(mid.document))
    expect((await stage.undo())?.id).toBe(first?.id)
    expect(documentHash((await stage.readDraft()).document)).toBe(documentHash(start.document))
    expect(await stage.undo()).toBeNull()

    expect((await stage.redo())?.id).toBe(first?.id)
    expect((await stage.redo())?.id).toBe(second?.id)
    expect(await cellColor(stage, 1, 1)).toBe(RED)
    expect((await stage.readDraft()).history).toEqual({ done: [first?.id, second?.id], undone: [] })
  })

  it('changes nothing when one before colour is wrong, or the draft changed since it was read', async () => {
    const { stage } = await setup()
    const start = await stage.readDraft()
    const hash = documentHash(start.document)
    const wrong = { type: 'cells', layerId: 'body', frameId: 'f1', cells: [{ x: 0, y: 0, before: null, after: RED }, { x: 1, y: 1, before: RED, after: DARK }] }
    await expect(stage.applyEdit({ author: 'human', baseHash: hash, changes: [wrong] })).rejects.toThrow('before와 달라')
    expect(await cellColor(stage, 0, 0)).toBeNull()
    await expect(stage.applyEdit({ author: 'human', baseHash: 'old', changes: [paintRed(0, 0, null)] })).rejects.toThrow('그사이 작업본이 바뀌었습니다')
    const green = { ...paintRed(0, 0, null), cells: [{ x: 0, y: 0, before: null, after: '#00ff00' }] }
    await expect(stage.applyEdit({ author: 'human', baseHash: hash, changes: [green] })).rejects.toThrow('팔레트 밖')
    expect((await stage.readDraft()).history.done).toEqual([])
  })

  it('needs a reason from an AI run', async () => {
    const { stage } = await setup()
    const hash = documentHash((await stage.readDraft()).document)
    await expect(stage.applyEdit({ author: 'run:r2', baseHash: hash, changes: [paintRed(0, 0, null)] })).rejects.toThrow('이유를 적어야')
  })

  it('records and undoes a value change that is not a cell (scene values later)', async () => {
    const { stage } = await setup()
    const start = await stage.readDraft()
    const bundle = await stage.applyEdit({
      author: 'human',
      baseHash: documentHash(start.document),
      changes: [{ type: 'value', path: ['frames', 0, 'durationMs'], before: 100, after: 140 }]
    })
    expect(bundle?.changes).toEqual([{ type: 'value', path: ['frames', 0, 'durationMs'], before: 100, after: 140 }])
    expect((await stage.readDraft()).document.frames[0].durationMs).toBe(140)
    await stage.undo()
    expect((await stage.readDraft()).document.frames[0].durationMs).toBe(100)
  })

  it('only a person confirms; versions are numbered and keep the document hash', async () => {
    const { stage } = await setup()
    await expect(stage.commitVersion('run:r3')).rejects.toThrow('사람이 확정')
    const v1 = await stage.commitVersion('human')
    expect(v1.version).toBe(1)
    const draft = await stage.readDraft()
    await stage.applyEdit({ author: 'human', baseHash: documentHash(draft.document), changes: [paintRed(0, 0, null)] })
    const v2 = await stage.commitVersion('human')
    expect(v2.version).toBe(2)
    expect(await stage.listVersions()).toEqual([1, 2])
    expect((await stage.readVersion(1)).documentHash).toBe(v1.documentHash)
    expect(v2.documentHash).not.toBe(v1.documentHash)
  })
})
