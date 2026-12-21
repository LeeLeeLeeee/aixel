import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openAsset, saveAssetMeta } from '../../src/core/asset'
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
  vi.unstubAllGlobals()
  vi.resetModules()
})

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
    before.clearMotionRedoDraft(other)
    await vi.waitFor(async () => expect(await readRedoDrafts(target)).toEqual({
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
    await saveRedoDraft(target, JSON.stringify([['a'], null]), { text: '고칠 곳', cuts: { 1: 'a' } }, 1)
    expect(await exists(join(stage.dir, 'redo-requests.json'))).toBe(true)

    await discardMotionDraft(target, async () => undefined)
    expect(await exists(stage.dir)).toBe(false)
    await saveRedoDraft(target, JSON.stringify([['a'], null]), { text: '늦은 글', cuts: { 1: 'a' } }, 2)
    expect(await exists(stage.dir)).toBe(false)
  })

  // review-runrace 5: windows keep their own save state; the file keeps the newest by when the words were written.
  it('다른 창의 늦게 도착한 옛 저장이 이미 보낸 글을 되살리지 않는다', async () => {
    const { target } = await motionAsset()
    const key = JSON.stringify([['a'], null])
    await saveRedoDraft(target, key, null, 200)
    await saveRedoDraft(target, key, { text: '옛 글', cuts: { 1: 'a' } }, 100)
    expect(await readRedoDrafts(target)).toEqual({})
    await saveRedoDraft(target, key, { text: '새로 쓴 글', cuts: { 1: 'a' } }, 300)
    expect(await readRedoDrafts(target)).toEqual({ [key]: { text: '새로 쓴 글', cuts: { 1: 'a' } } })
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
    await vi.waitFor(async () => expect(await readRedoDrafts(target)).toEqual({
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
    expect(Object.keys(await readRedoDrafts(target))).toHaveLength(1)
    await module.clearMotionRedoDraft(key)
    expect(await readRedoDrafts(target)).toEqual({})
  })
})
