import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
import * as fsx from '../../src/core/fsx'
import { exists, writeJsonAtomic } from '../../src/core/fsx'
import { importPicture } from '../../src/core/importPicture'
import type { PixelDocument } from '../../src/core/methods/pixel/document'
import { StageStore } from '../../src/core/stage'
import { discardMotionDraft, motionStageId } from '../../src/core/stages/motions'
import { pendingRedoDrafts, readRedoDrafts, saveRedoDraft } from '../../src/core/stages/redoDrafts'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

// issues-final 35: the redo request words a person wrote are kept in the motion's stage folder. They are there after
// the app starts again (the renderer's module read anew), and go with the stage when its draft is discarded.

async function motionAsset() {
  const lib = await tempLibrary()
  const png = await writeSamplePng(await tempDir())
  const { assetId } = await importPicture(lib, png, { name: '시험', palette: [DARK, RED] })
  const asset = await openAsset(lib, assetId)
  const id = randomUUID()
  const stage = new StageStore<PixelDocument>(asset, motionStageId(id))
  await mkdir(stage.dir, { recursive: true })
  await writeJsonAtomic(join(stage.dir, 'motion.json'), { request: { name: '걷기' } })
  asset.meta.motions['걷기'] = id
  await saveAssetMeta(asset)
  return { target: { root: lib.root, assetId, stageId: stage.stageId }, stage }
}

const ids = (...order: string[]) => order.map((id) => ({ id }))
const renderer = () => import('../../src/renderer/stage/motionRedoReason')

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.resetModules()
})

/** The words kept (sent ones left out), as the screens see them. */
const kept = async (target: Parameters<typeof readRedoDrafts>[0]) => Object.fromEntries(
  Object.entries(await readRedoDrafts(target)).flatMap(([key, { draft }]) => draft ? [[key, draft]] : []))

describe('사람이 쓴 다시 요청 글', () => {
  it('앱을 다시 켠 뒤에도 같은 컷의 글을 컷 번호를 맞춰 되살린다', async () => {
    const { target } = await motionAsset()
    vi.stubGlobal('window', { aixelMotions: { readRedoDrafts, saveRedoDraft } })
    const before = await renderer()
    const key = before.motionRedoDraftKey(target.root, target.assetId, target.stageId, ['b', 'c'])
    const other = before.motionRedoDraftKey(target.root, target.assetId, target.stageId, ['a'])
    await before.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    before.saveMotionRedoDraft(key, '컷 2: 앞팔', ids('a', 'b', 'c'), ['b', 'c'])
    before.saveMotionRedoDraft(key, '컷 2: 앞팔 길이\n컷 3: 발끝 정리', ids('a', 'b', 'c'), ['b', 'c'])
    before.saveMotionRedoDraft(other, '보낼 글', ids('a', 'b', 'c'), ['a'])
    await before.clearMotionRedoDraft(other)
    await vi.waitFor(async () => expect(await kept(target)).toEqual({
      [JSON.stringify([['b', 'c'], null])]: { text: '컷 2: 앞팔 길이\n컷 3: 발끝 정리', cuts: { 2: 'b', 3: 'c' } }
    }))

    vi.resetModules()
    const after = await renderer()
    expect(after.readMotionRedoDraft(key, ids('a', 'b', 'c'))).toBeUndefined()
    await after.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    // Cut a was removed meanwhile: the numbers follow the cuts.
    expect(after.readMotionRedoDraft(key, ids('b', 'c'))).toBe('컷 1: 앞팔 길이\n컷 2: 발끝 정리')
    expect(after.readMotionRedoDraft(other, ids('a', 'b', 'c'))).toBeUndefined()
  })

  it('동작 초안을 버리면 글도 함께 지우고, 늦게 온 저장이 폴더를 다시 만들지 않는다', async () => {
    const { target, stage } = await motionAsset()
    await saveRedoDraft(target, JSON.stringify([['a'], null]), { text: '고칠 곳', cuts: { 1: 'a' } }, 0, 'w1')
    expect(await exists(join(stage.dir, 'redo-requests.json'))).toBe(true)

    await discardMotionDraft(target, async () => undefined)
    expect(await exists(stage.dir)).toBe(false)
    await saveRedoDraft(target, JSON.stringify([['a'], null]), { text: '늦은 글', cuts: { 1: 'a' } }, 1, 'w1')
    expect(await exists(stage.dir)).toBe(false)
  })

  // review-runrace 5, review-runrace2 5: the file orders changes by its own revision, not by any window's clock. A save
  // over an older revision than another window's change is refused and given that change.
  it('다른 창의 늦게 도착한 옛 저장이 이미 보낸 글을 되살리지 않는다', async () => {
    const { target } = await motionAsset()
    const key = JSON.stringify([['a'], null])
    expect(await saveRedoDraft(target, key, { text: 'A가 쓴 글', cuts: { 1: 'a' } }, 0, 'A')).toEqual({ rev: 1 })
    // B read revision 1, sent it and removes it; A's save still on its way was made over revision 0.
    expect(await saveRedoDraft(target, key, null, 1, 'B')).toEqual({ rev: 2 })
    expect(await saveRedoDraft(target, key, { text: 'A의 늦은 글', cuts: { 1: 'a' } }, 0, 'A')).toEqual({ conflict: { draft: null, rev: 2 } })
    expect(await kept(target)).toEqual({})
    // Over the revision it was given, A writes again.
    expect(await saveRedoDraft(target, key, { text: '새로 쓴 글', cuts: { 1: 'a' } }, 2, 'A')).toEqual({ rev: 3 })
    expect(await kept(target)).toEqual({ [key]: { text: '새로 쓴 글', cuts: { 1: 'a' } } })
  })

  it('한 창이 잇달아 보낸 저장은 시각과 상관없이 나중 것이 남는다', async () => {
    const { target } = await motionAsset()
    const key = JSON.stringify([['a'], null])
    const first = saveRedoDraft(target, key, { text: '먼저 쓴 글', cuts: { 1: 'a' } }, 0, 'A')
    const second = saveRedoDraft(target, key, { text: '나중 쓴 글', cuts: { 1: 'a' } }, 0, 'A')
    await Promise.all([first, second])
    expect(await saveRedoDraft(target, key, { text: '마지막 글', cuts: { 1: 'a' } }, 0, 'A')).toMatchObject({ rev: expect.any(Number) })
    expect(await kept(target)).toEqual({ [key]: { text: '마지막 글', cuts: { 1: 'a' } } })
  })

  // review-runrace2 1: words an earlier build kept (no revision) are read, and kept when other words are saved.
  it('예전 형식으로 저장한 글을 읽고 다른 글을 저장해도 남긴다', async () => {
    const { target, stage } = await motionAsset()
    const old = JSON.stringify([['a'], null])
    const other = JSON.stringify([['b'], null])
    await writeFile(join(stage.dir, 'redo-requests.json'), JSON.stringify({ [old]: { text: '옛 글', cuts: { 1: 'a' } } }))
    expect(await readRedoDrafts(target)).toEqual({ [old]: { draft: { text: '옛 글', cuts: { 1: 'a' } }, rev: 0 } })
    await saveRedoDraft(target, other, { text: '새 글', cuts: { 1: 'b' } }, 0, 'A')
    expect(await kept(target)).toEqual({ [old]: { text: '옛 글', cuts: { 1: 'a' } }, [other]: { text: '새 글', cuts: { 1: 'b' } } })
  })

  // review-runrace2 8: a file that cannot be read is not taken as empty: reading fails (shown) and no save writes over it.
  it('읽지 못하는 글 파일은 빈 것으로 보지 않고 저장이 덮어쓰지 않는다', async () => {
    const { target, stage } = await motionAsset()
    const path = join(stage.dir, 'redo-requests.json')
    await writeFile(path, '{ 깨진')
    await expect(readRedoDrafts(target)).rejects.toThrow()
    await expect(saveRedoDraft(target, JSON.stringify([['a'], null]), { text: '새 글', cuts: { 1: 'a' } }, 0, 'A')).rejects.toThrow()
    expect(await readFile(path, 'utf8')).toBe('{ 깨진')
    vi.stubGlobal('window', { aixelMotions: { readRedoDrafts, saveRedoDraft } })
    const module = await renderer()
    await module.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    expect(module.motionRedoDraftsState(target.root, target.assetId, target.stageId)).toBe('failed')
  })

  // review-runrace2 6: each opening reads the file again, so words another window saved meanwhile are seen.
  it('다시 열면 다른 창이 그사이 저장한 글을 읽는다', async () => {
    const { target } = await motionAsset()
    vi.stubGlobal('window', { aixelMotions: { readRedoDrafts, saveRedoDraft } })
    const a = await renderer()
    vi.resetModules()
    const b = await renderer()
    const key = a.motionRedoDraftKey(target.root, target.assetId, target.stageId, ['a'])
    await a.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    await b.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    a.saveMotionRedoDraft(key, 'A의 글', ids('a'), ['a'])
    await pendingRedoDrafts()
    const reading = b.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    expect(b.motionRedoDraftsState(target.root, target.assetId, target.stageId)).toBe('loading')
    await reading
    expect(b.readMotionRedoDraft(key, ids('a'))).toBe('A의 글')
    // B sends it; A, opened again, no longer has it.
    await b.clearMotionRedoDraft(key)
    await a.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    expect(a.readMotionRedoDraft(key, ids('a'))).toBeUndefined()
  })

  // review-runrace2 9: a removal that could not be written fails the send's wait, and a save that failed is tried once
  // more before the app quits.
  it('보낸 글 지우기에 실패하면 실패로 알린다', async () => {
    const { target } = await motionAsset()
    vi.stubGlobal('window', { aixelMotions: { readRedoDrafts, saveRedoDraft: async () => { throw new Error('디스크 가득 참') } } })
    const module = await renderer()
    const key = module.motionRedoDraftKey(target.root, target.assetId, target.stageId, ['a'])
    await expect(module.clearMotionRedoDraft(key)).rejects.toThrow('디스크 가득 참')
    expect(module.motionRedoSaveProblem()).toBe('디스크 가득 참')
  })

  it('저장에 실패한 글은 앱을 닫기 전에 한 번 더 저장한다', async () => {
    const { target } = await motionAsset()
    const write = fsx.writeJsonAtomic
    let fail = true
    vi.spyOn(fsx, 'writeJsonAtomic').mockImplementation(async (file, data, hooks) => {
      if (fail && String(file).endsWith('redo-requests.json')) throw new Error('디스크 가득 참')
      return write(file, data, hooks)
    })
    const key = JSON.stringify([['a'], null])
    await expect(saveRedoDraft(target, key, { text: '글', cuts: { 1: 'a' } }, 0, 'A')).rejects.toThrow('디스크 가득 참')
    fail = false
    const pending = pendingRedoDrafts()
    expect(pending).toBeDefined()
    await pending
    expect(await kept(target)).toEqual({ [key]: { text: '글', cuts: { 1: 'a' } } })
  })

  // review-runrace 3: until the stored words are read, the screens hold the request back.
  it('저장한 글을 읽기 전과 읽지 못했을 때를 알려 준다', async () => {
    const { target } = await motionAsset()
    let finish: () => void = () => undefined
    let fail = true
    vi.stubGlobal('window', { aixelMotions: {
      readRedoDrafts: async (t: typeof target) => {
        await new Promise<void>((done) => { finish = done })
        if (fail) throw new Error('읽기 실패')
        return readRedoDrafts(t)
      },
      saveRedoDraft
    } })
    const module = await renderer()
    const loading = module.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    expect(module.motionRedoDraftsState(target.root, target.assetId, target.stageId)).toBe('loading')
    finish()
    await loading
    expect(module.motionRedoDraftsState(target.root, target.assetId, target.stageId)).toBe('failed')
    fail = false
    const again = module.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    finish()
    await again
    expect(module.motionRedoDraftsState(target.root, target.assetId, target.stageId)).toBe('ready')
  })

  // review-runrace 6: a failed save is shown, and the newest words (typed while it was failing) are saved again.
  it('저장에 실패하면 알리고 마지막 글을 다시 저장한다', async () => {
    const { target } = await motionAsset()
    let failures = 1
    vi.stubGlobal('window', { aixelMotions: {
      readRedoDrafts,
      saveRedoDraft: async (...args: Parameters<typeof saveRedoDraft>) => {
        if (failures-- > 0) {
          await new Promise((done) => setTimeout(done, 50))
          throw new Error('디스크 가득 참')
        }
        return saveRedoDraft(...args)
      }
    } })
    const module = await renderer()
    const key = module.motionRedoDraftKey(target.root, target.assetId, target.stageId, ['a'])
    module.saveMotionRedoDraft(key, '첫 글', ids('a'), ['a'])
    module.saveMotionRedoDraft(key, '마지막 글', ids('a'), ['a'])
    await vi.waitFor(() => expect(module.motionRedoSaveProblem()).toBe('디스크 가득 참'))
    await vi.waitFor(async () => expect(await kept(target)).toEqual({
      [JSON.stringify([['a'], null])]: { text: '마지막 글', cuts: { 1: 'a' } }
    }), { timeout: 5000 })
    await vi.waitFor(() => expect(module.motionRedoSaveProblem()).toBeNull(), { timeout: 5000 })
  })

  // review-runrace 7: sending waits for the words to be removed on disk, and the app waits for saves before it quits.
  it('보낸 글 지우기를 기다리고, 앱을 닫기 전에 남은 저장을 마친다', async () => {
    const { target } = await motionAsset()
    vi.stubGlobal('window', { aixelMotions: { readRedoDrafts, saveRedoDraft } })
    const module = await renderer()
    const key = module.motionRedoDraftKey(target.root, target.assetId, target.stageId, ['a'])
    await module.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    module.saveMotionRedoDraft(key, '보낼 글', ids('a'), ['a'])
    await pendingRedoDrafts()
    expect(Object.keys(await kept(target))).toHaveLength(1)
    await module.clearMotionRedoDraft(key)
    expect(await kept(target)).toEqual({})
  })
  // review-runrace2 5 (리드): when another window changed the words first, the person's own words stay in the box; the
  // other window's are offered (see them / save mine), never put in silently.
  it('다른 창이 먼저 바꾼 글과 부딪쳐도 내가 쓴 글을 그대로 두고 고르게 한다', async () => {
    const { target } = await motionAsset()
    vi.stubGlobal('window', { aixelMotions: { readRedoDrafts, saveRedoDraft } })
    const a = await renderer()
    vi.resetModules()
    const b = await renderer()
    const key = a.motionRedoDraftKey(target.root, target.assetId, target.stageId, ['a'])
    await a.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    await b.loadMotionRedoDrafts(target.root, target.assetId, target.stageId)
    a.saveMotionRedoDraft(key, 'A의 글', ids('a'), ['a'])
    await pendingRedoDrafts()
    b.saveMotionRedoDraft(key, 'B의 글', ids('a'), ['a'])
    await pendingRedoDrafts()
    await new Promise((done) => setTimeout(done, 0))
    expect(b.readMotionRedoDraft(key, ids('a'))).toBe('B의 글')
    expect(b.motionRedoConflict(key)).toEqual({ text: 'A의 글' })
    // 「내 글로 저장」: B's words go over A's.
    await b.keepMyRedoDraft(key)
    expect(b.motionRedoConflict(key)).toBeNull()
    expect(await kept(target)).toEqual({ [JSON.stringify([['a'], null])]: { text: 'B의 글', cuts: { 1: 'a' } } })

    // A, not having read B's, writes again: A's words stay and B's are offered; 「그 글 보기」 shows B's.
    a.saveMotionRedoDraft(key, 'A의 새 글', ids('a'), ['a'])
    await pendingRedoDrafts()
    await new Promise((done) => setTimeout(done, 0))
    expect(a.readMotionRedoDraft(key, ids('a'))).toBe('A의 새 글')
    expect(a.motionRedoConflict(key)).toEqual({ text: 'B의 글' })
    a.showOtherRedoDraft(key)
    expect(a.readMotionRedoDraft(key, ids('a'))).toBe('B의 글')
    expect(a.motionRedoConflict(key)).toBeNull()
    expect(await kept(target)).toEqual({ [JSON.stringify([['a'], null])]: { text: 'B의 글', cuts: { 1: 'a' } } })
  })
})
