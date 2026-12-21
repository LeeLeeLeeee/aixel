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
import { readRedoDrafts, saveRedoDraft } from '../../src/core/stages/redoDrafts'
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
    await saveRedoDraft(target, JSON.stringify([['a'], null]), { text: '고칠 곳', cuts: { 1: 'a' } })
    expect(await exists(join(stage.dir, 'redo-requests.json'))).toBe(true)

    await discardMotionDraft(target, async () => undefined)
    expect(await exists(stage.dir)).toBe(false)
    await expect(saveRedoDraft(target, JSON.stringify([['a'], null]), { text: '늦은 글', cuts: { 1: 'a' } })).rejects.toThrow('동작을 찾을 수 없습니다')
    expect(await exists(stage.dir)).toBe(false)
  })
})
