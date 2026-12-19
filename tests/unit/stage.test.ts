import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, readdir, readFile, utimes } from 'node:fs/promises'
import { builtinModules } from 'node:module'
import { join } from 'node:path'
import { build } from 'vite'
import { describe, expect, it } from 'vitest'
import { openAsset } from '../../src/core/asset'
import { writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import type { Library } from '../../src/core/library'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { decodePng, pixelAt } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { summarizeAssets } from '../../src/core/summary'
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
  it('검사나 배율 파일이 없던 작업본은 받기를 되돌리면 파일도 사라진다', async () => {
    const { stage } = await setup()
    const baseHash = documentHash((await stage.readDraft()).document)
    const name = 'plan-scale.json'
    const after = { step: 7, cellStep: 2 }
    await stage.saveEdit({ author: 'human', baseHash, changes: [], linked: [{ name, after }] })
    await stage.undoEdit()
    expect(await readdir(stage.dir)).not.toContain(name)
    await stage.redo()
    expect(JSON.parse(await readFile(join(stage.dir, name), 'utf8'))).toEqual(after)
  })

  it('serializes concurrent creation of the same draft', async () => {
    const { stage } = await setup()
    const { document } = await stage.readDraft()
    const hooks = {
      beforeRename: async (path: string) => {
        expect(await readdir(join(path, '..'))).toContain('.lock')
      }
    }
    const first = new StageStore<PixelDocument>(stage.asset, '05-parts', hooks)
    const second = new StageStore<PixelDocument>(stage.asset, '05-parts', hooks)
    const results = await Promise.allSettled([first.createDraft(document, 'human'), second.createDraft(document, 'tool:import-picture')])
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    for (const result of results) {
      if (result.status === 'fulfilled') expect(await first.readDraft()).toEqual(result.value)
      if (result.status === 'rejected') expect(result.reason).toEqual(new Error('이미 작업본이 있습니다: 05-parts'))
    }
  })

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

  it('writes a linked stage file with the edit and puts it back on undo, forward on redo; a stale edit writes neither', async () => {
    const { stage } = await setup()
    const file = join(stage.dir, 'motion.json')
    await writeJsonAtomic(file, { v: 1 })
    const start = await stage.readDraft()
    await expect(stage.saveEdit({ author: 'human', baseHash: 'old', changes: [paintRed(0, 0, null)], linked: [{ name: 'motion.json', after: { v: 2 } }] }))
      .rejects.toThrow('그사이 작업본이 바뀌었습니다')
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ v: 1 })
    await expect(stage.saveEdit({ author: 'human', baseHash: documentHash(start.document), changes: [paintRed(0, 0, null)], linked: [{ name: '../x.json', after: {} }] }))
      .rejects.toThrow('편집과 함께 바꿀 수 없는 파일입니다')
    await stage.saveEdit({ author: 'human', baseHash: documentHash(start.document), changes: [paintRed(0, 0, null)], linked: [{ name: 'motion.json', after: { v: 2 } }] })
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ v: 2 })
    await stage.undo()
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ v: 1 })
    await stage.redo()
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual({ v: 2 })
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
  it('preserves v1 version hashes and reads old undo and redo records after migration', async () => {
    const { lib, stage } = await setup()
    const before = await stage.readDraft()
    const change = await stage.applyEdit({ author: 'human', baseHash: documentHash(before.document), changes: [paintRed(0, 0, null)] })
    if (!change) throw new Error('missing edit')
    const after = await stage.readDraft()
    const confirmed = await stage.commitVersion('human')
    const legacy = ({ tags: _tags, ...doc }: PixelDocument) => ({ ...doc, schemaVersion: 1 })
    const beforeHash = documentHash(legacy(before.document))
    const afterHash = documentHash(legacy(after.document))
    await writeJsonAtomic(join(stage.dir, 'draft.json'), { ...after, document: legacy(after.document) })
    await writeJsonAtomic(join(stage.dir, 'versions/v1.json'), { ...confirmed, document: legacy(after.document), documentHash: afterHash })
    await writeJsonAtomic(join(stage.dir, 'edits', `${change.id}.json`), { ...change, beforeHash, afterHash })

    expect(await stage.readVersion(1)).toMatchObject({ documentHash: afterHash, document: { schemaVersion: 3, tags: [] } })
    expect((await summarizeAssets(lib))[0].stateText).toBe('1판 확정')
    expect((await stage.undo())?.id).toBe(change.id)
    expect(await cellColor(stage, 0, 0)).toBeNull()
    expect((await stage.redo())?.id).toBe(change.id)
    expect(await cellColor(stage, 0, 0)).toBe(RED)
  })

  it('reclaims an old lock left by a stopped writer', async () => {
    const { stage } = await setup()
    const lock = join(stage.dir, '.lock')
    const owner = join(lock, '2147483647-00000000-0000-0000-0000-000000000000')
    await mkdir(owner, { recursive: true })
    const old = new Date(Date.now() - 31_000)
    await utimes(lock, old, old)
    expect(await stage.undo()).toBeNull()
    expect(await readdir(stage.dir)).not.toContain('.lock')
  })

  it('serializes writers in two processes and rejects the second edit with the same base hash', async () => {
    const { lib, stage } = await setup()
    const hash = documentHash((await stage.readDraft()).document)
    const outDir = await tempDir()
    await build({
      configFile: false,
      logLevel: 'silent',
      build: {
        outDir,
        minify: false,
        lib: { entry: join(__dirname, '../fixtures/stage-writer.ts'), formats: ['cjs'], fileName: () => 'stage-writer.cjs' },
        rollupOptions: { external: [/^node:/, ...builtinModules] }
      }
    })
    const children = [0, 1].map((x) => fork(join(outDir, 'stage-writer.cjs'), [lib.root, stage.asset.meta.assetId, hash, String(x)]))
    try {
      const ready = await Promise.all(children.map((child) => once(child, 'message')))
      expect(ready.map(([message]) => message)).toEqual(['ready', 'ready'])
      const results = Promise.all(children.map((child) => once(child, 'message')))
      const exited = Promise.all(children.map((child) => once(child, 'exit')))
      for (const child of children) child.send('write')
      expect((await results).map(([message]) => message).sort()).toEqual(['saved', '그사이 작업본이 바뀌었습니다. 다시 읽고 고쳐 주세요'])
      expect(await exited).toEqual([[0, null], [0, null]])
      expect((await stage.readDraft()).history.done).toHaveLength(1)
      expect((await readdir(join(stage.dir, 'edits')))).toHaveLength(1)
      expect(await readdir(stage.dir)).not.toContain('.lock')
      const colors = [await cellColor(stage, 0, 0), await cellColor(stage, 1, 0)]
      expect(colors.filter((color) => color === RED)).toHaveLength(1)
    } finally {
      for (const child of children) {
        if (child.exitCode === null) child.kill()
      }
    }
  }, 15_000)
})
