import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { applyCleanup, previewCleanup } from '../../src/core/cleanup'
import { exists, writeJsonAtomic } from '../../src/core/fsx'
import { sha256 } from '../../src/core/hash'
import { importPicture } from '../../src/core/importPicture'
import type { Library } from '../../src/core/library'
import { writeHold } from '../../src/core/migrationHold'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { documentHash, StageStore } from '../../src/core/stage'
import { appendDesignCandidates, createCharacter, openStage, pickCandidate } from '../../src/core/stages'
import { readCandidates } from '../../src/core/stages/state'
import type { StageTarget } from '../../src/shared/stages'
import { DARK, RED, tempDir, tempLibrary, writeSamplePng } from './helpers'

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, rm: vi.fn(fs.rm) }
})

const LATER = (): Date => new Date(Date.now() + 10 * 24 * 60 * 60 * 1000)
const design = (asset: AssetHandle): StageTarget => ({ root: asset.lib.root, assetId: asset.meta.assetId, stageId: '01-design' })

function picture(color: string): Buffer {
  const image = blankImage(16, 16)
  for (let i = 4; i < 12; i++) setPixel(image, i, i, color)
  return encodePng(image)
}

const blobPath = (asset: AssetHandle, hash: string): string => `assets/${asset.meta.assetId}/blobs/${hash}.png`

/** A character with three designs: 3 is drawn from 1 and chosen; 2 was never chosen. Plus caches and a loose blob. */
async function library(): Promise<{ lib: Library; knight: AssetHandle; ids: string[]; blobs: string[]; keptCache: string; goneCache: string; goneReview: string; loose: string }> {
  const lib = await tempLibrary()
  const { asset: knight } = await createCharacter(lib.root, { name: '기사', request: '기사', gameId: null })
  const [c1] = await appendDesignCandidates(design(knight), [{ bytes: picture('#aa3030'), tool: 'claude' }])
  const [c2] = await appendDesignCandidates(design(knight), [{ bytes: picture('#30aa30'), tool: 'claude' }])
  const [c3] = await appendDesignCandidates(design(knight), [{ bytes: picture('#3030aa'), tool: 'claude', fromCandidate: c1.id }])
  await pickCandidate(design(knight), c3.id)
  const records = await readCandidates(knight)
  const stage = join(knight.dir, 'stages', '01-design')
  const draftHash = documentHash((await new StageStore(knight, '01-design').readDraft()).document)
  const keptCache = join(stage, 'checks', `${draftHash}.json`)
  const goneCache = join(stage, 'checks', `${sha256('지난 작업본')}.json`)
  const goneReview = join(stage, 'reviews', `v1-${sha256('지난 동작')}.json`)
  for (const path of [keptCache, goneCache, goneReview]) await writeJsonAtomic(path, { checks: [], proposals: [] })
  const loose = (await knight.blobs.put(picture('#888888'), 'png')).hash
  return { lib, knight, ids: [c1.id, c2.id, c3.id], blobs: records.map(({ blob }) => blob), keptCache, goneCache, goneReview, loose }
}

describe('M7a 라이브러리 정리', () => {
  it('미리보기는 고르지 않은 옛 시안, 쓰지 않는 검토 캐시, 참조 없는 blob만 고르고 아무것도 지우지 않는다', async () => {
    const { lib, knight, blobs, goneCache, goneReview, loose } = await library()
    const { preview, assetNames } = await previewCleanup(lib.root, { olderThanDays: 7, now: LATER() })
    const id = knight.meta.assetId
    expect(preview.targets.map(({ path, category }) => [path, category])).toEqual([
      [blobPath(knight, blobs[1]), 'unused-design'],
      [`assets/${id}/stages/01-design/checks/${sha256('지난 작업본')}.json`, 'review-cache'],
      [`assets/${id}/stages/01-design/reviews/v1-${sha256('지난 동작')}.json`, 'review-cache'],
      [blobPath(knight, loose), 'unreferenced-blob']
    ])
    expect(preview.totals['review-cache'].files).toBe(2)
    expect(preview.bytes).toBe(preview.targets.reduce((sum, t) => sum + t.bytes, 0))
    expect(preview.blocked).toEqual([])
    expect(assetNames[id]).toBe('기사')
    expect(Date.parse(preview.createdAt) - Date.parse(preview.blobsBefore)).toBeGreaterThanOrEqual(24 * 60 * 60 * 1000)
    for (const path of [goneCache, goneReview]) expect(await exists(path)).toBe(true)
    expect(await exists(join(lib.root, '.cleanup', `${preview.previewId}.json`))).toBe(true)
  })

  it('새 시안과 막 넣은 blob은 고르지 않는다(24시간 유예)', async () => {
    const { lib } = await library()
    const { preview } = await previewCleanup(lib.root, { olderThanDays: 0 })
    // Caches are old enough (0 days); every picture file was just put, so none of them qualifies yet.
    expect(preview.targets.map(({ category }) => category)).toEqual(['review-cache', 'review-cache'])
  })

  it('확인한 미리보기로 지우면 보존 대상은 남고 01 화면도 그대로 열린다', async () => {
    const { lib, knight, ids, blobs, keptCache, goneCache, loose } = await library()
    const { preview } = await previewCleanup(lib.root, { olderThanDays: 7, now: LATER() })
    const result = await applyCleanup({ previewId: preview.previewId, library: preview.library })
    expect(result.skipped).toEqual([])
    expect(result.removed.map(({ path }) => path)).toEqual(preview.targets.map(({ path }) => path))
    expect((await readCandidates(knight)).map(({ id }) => id)).toEqual([ids[0], ids[2]])
    expect(await knight.blobs.has({ hash: blobs[0], ext: 'png' })).toBe(true)
    expect(await knight.blobs.has({ hash: blobs[2], ext: 'png' })).toBe(true)
    expect(await knight.blobs.has({ hash: blobs[1], ext: 'png' })).toBe(false)
    expect(await knight.blobs.has({ hash: loose, ext: 'png' })).toBe(false)
    expect(await exists(keptCache)).toBe(true)
    expect(await exists(goneCache)).toBe(false)
    const view = await openStage(design(knight))
    expect(view.design?.candidates.map(({ number }) => number)).toEqual([1, 3])
    expect(view.design?.pickedId).toBe(ids[2])
    expect(await exists(join(lib.root, '.cleanup', `${preview.previewId}.json`))).toBe(false)
    // The next design takes the number after the highest one left, not the count.
    const [next] = await appendDesignCandidates(design(knight), [{ bytes: picture('#aaaa30'), tool: 'claude' }])
    expect(next.number).toBe(4)
  })

  it('남는 시안이 합쳐진 재질 조각은 지우지 않고, 지우는 시안의 조각은 함께 지운다', async () => {
    const { lib, knight, ids } = await library()
    const [upper, lower] = [picture('#123456'), picture('#654321')]
    await appendDesignCandidates(design(knight), [{ bytes: picture('#abcdef'), materials: { upper }, fromCandidate: ids[0] }, { bytes: picture('#fedcba'), materials: { lower } }])
    const [kept, gone] = (await readCandidates(knight)).slice(-2)
    await pickCandidate(design(knight), kept.id)
    const paths = (await previewCleanup(lib.root, { olderThanDays: 7, now: LATER() })).preview.targets.map(({ path }) => path)
    expect(paths).not.toContain(blobPath(knight, kept.materials!.upper!))
    expect(paths).toContain(blobPath(knight, gone.materials!.lower!))
  })

  it('남는 시안의 「경계 보정 전」 그림은 지우지 않고, 지우는 시안의 것은 함께 지운다', async () => {
    const { lib, knight } = await library()
    await appendDesignCandidates(design(knight), [
      { bytes: picture('#abcdef'), tool: 'compose', tileJoinBefore: picture('#123456') },
      { bytes: picture('#fedcba'), tool: 'compose', tileJoinBefore: picture('#654321') }
    ])
    const [kept, gone] = (await readCandidates(knight)).slice(-2)
    await pickCandidate(design(knight), kept.id)
    const { preview } = await previewCleanup(lib.root, { olderThanDays: 7, now: LATER() })
    const paths = preview.targets.map(({ path }) => path)
    expect(paths).not.toContain(blobPath(knight, kept.tileJoinBeforeBlob!))
    expect(paths).toContain(blobPath(knight, gone.tileJoinBeforeBlob!))
    await applyCleanup({ previewId: preview.previewId, library: preview.library })
    expect((await openStage(design(knight))).design?.candidates.find(({ id }) => id === kept.id)?.tileJoinBefore).toMatch(/^data:image/)
  })

  it('지우기 직전에 다시 읽어 그사이 쓰게 된 blob, 바뀐 파일, 이전 중이 된 에셋은 건너뛴다', async () => {
    const { lib, knight, goneCache, loose } = await library()
    const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '생쥐', palette: [DARK, RED] })
    const mouse = await openAsset(lib, assetId)
    const mouseLoose = (await mouse.blobs.put(picture('#555555'), 'png')).hash
    const { preview } = await previewCleanup(lib.root, { olderThanDays: 7, now: LATER() })
    expect(preview.targets.map(({ path }) => path)).toContain(blobPath(mouse, mouseLoose))

    await writeJsonAtomic(join(knight.dir, 'stages', '04-touch', 'attempts', 'later.json'), { note: `${loose}.png` })
    await writeFile(goneCache, '{"checks":[],"proposals":[],"changed":true}')
    await writeHold(mouse.dir, { planId: 'plan-1', entryId: 'entry-1', sourceRoot: '/copies/lab', state: 'prepared', heldAt: preview.createdAt, exportVersion: 1 })
    const result = await applyCleanup({ previewId: preview.previewId, library: preview.library })
    const reasons = Object.fromEntries(result.skipped.map(({ target, message }) => [target.path, message]))
    expect(reasons[blobPath(knight, loose)]).toContain('쓰는 곳이 있거나')
    expect(Object.entries(reasons).find(([path]) => path.endsWith(`${sha256('지난 작업본')}.json`))?.[1]).toContain('파일이 바뀌었습니다')
    expect(reasons[blobPath(mouse, mouseLoose)]).toContain('이전 중인 에셋')
    expect(await mouse.blobs.has({ hash: mouseLoose, ext: 'png' })).toBe(true)
    expect(result.removed.map(({ category }) => category)).toEqual(['unused-design', 'review-cache'])
  })

  it('이전 중인 에셋은 미리보기에서도 빼고, 다른 라이브러리 ID로는 지우지 않는다', async () => {
    const { lib, knight } = await library()
    await writeHold(knight.dir, { planId: 'plan-1', entryId: 'entry-1', sourceRoot: '/copies/lab', state: 'deferred', heldAt: new Date().toISOString(), exportVersion: 1 })
    const { preview } = await previewCleanup(lib.root, { olderThanDays: 7, now: LATER() })
    expect(preview.targets).toEqual([])
    await expect(applyCleanup({ previewId: preview.previewId, library: { root: lib.root, libraryId: 'other' } })).rejects.toThrow('라이브러리 ID')
  })

  it('참조를 읽지 못한 에셋은 그 에셋을 멈추고, blob 삭제는 라이브러리 전체에서 멈춘다', async () => {
    const { lib, knight, blobs } = await library()
    const { assetId } = await importPicture(lib, await writeSamplePng(await tempDir()), { name: '생쥐', palette: [DARK, RED] })
    const mouse = await openAsset(lib, assetId)
    await writeFile(join(mouse.dir, 'stages', '04-touch', 'broken.json'), '{"document": ')
    const { preview } = await previewCleanup(lib.root, { olderThanDays: 7, now: LATER() })
    expect(preview.targets.map(({ category }) => category)).toEqual(['review-cache', 'review-cache'])
    expect(preview.targets.every(({ path }) => path.startsWith(`assets/${knight.meta.assetId}/`))).toBe(true)
    expect(preview.blocked.map(({ category, scope }) => [category, scope])).toEqual([
      ['unused-design', `assets/${assetId}`], ['review-cache', `assets/${assetId}`], ['unused-design', '모든 에셋'], ['unreferenced-blob', '모든 에셋']
    ])
    expect(preview.blocked[0].message).toContain(`assets/${assetId}/stages/04-touch/broken.json을 읽지 못했습니다`)
    await applyCleanup({ previewId: preview.previewId, library: preview.library })
    expect(await knight.blobs.has({ hash: blobs[1], ext: 'png' })).toBe(true)
    expect((await readdir(join(knight.dir, 'stages', '01-design', 'checks'))).length).toBe(1)
    expect(JSON.parse(await readFile(join(mouse.dir, 'meta.json'), 'utf8')).name).toBe('생쥐')
  })

  it('M28 몸 그림 실행의 깨진 구조 글은 라이브러리 정리를 막지 않는다', async () => {
    const { lib } = await library()
    const before = (await previewCleanup(lib.root, { olderThanDays: 7, now: LATER() })).preview
    const out = join(lib.root, 'mannequin', 'sketches', '20261210000000-abcdef12', 'runs', 'r1', 'work', 'out')
    await mkdir(out, { recursive: true })
    await writeFile(join(out, 'candidate-1.json'), '{"parts": ')
    const { preview } = await previewCleanup(lib.root, { olderThanDays: 7, now: LATER() })
    expect(preview.blocked).toEqual([])
    expect(preview.targets.map(({ path }) => path)).toEqual(before.targets.map(({ path }) => path))
  })
})

it('삭제 중 같은 PNG를 다시 넣으면 정리가 끝난 뒤 그림을 저장합니다', async () => {
  const { lib, knight, loose } = await library()
  const path = join(lib.root, blobPath(knight, loose))
  const bytes = await readFile(path)
  const { preview } = await previewCleanup(lib.root, { olderThanDays: 7, now: LATER() })
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  let atRemoval!: () => void
  let allowRemoval!: () => void
  const removing = new Promise<void>((resolve) => { atRemoval = resolve })
  const resume = new Promise<void>((resolve) => { allowRemoval = resolve })
  vi.mocked(rm).mockImplementation(async (file, options) => {
    if (file === path) {
      atRemoval()
      await resume
    }
    return actual.rm(file, options)
  })
  const cleaning = applyCleanup({ previewId: preview.previewId, library: preview.library })
  try {
    await Promise.race([removing, cleaning.then(() => { throw new Error('삭제 지점에 닿지 않았습니다') })])
    const writing = knight.blobs.put(bytes, 'png')
    const first = await Promise.race([writing.then(() => 'put'), new Promise((resolve) => setTimeout(() => resolve('wait'), 75))])
    allowRemoval()
    await Promise.all([cleaning, writing])
    expect(first).toBe('wait')
    expect(await knight.blobs.get({ hash: loose, ext: 'png' })).toEqual(bytes)
  } finally {
    allowRemoval()
    await cleaning
    vi.mocked(rm).mockReset()
  }
})
