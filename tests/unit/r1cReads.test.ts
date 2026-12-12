import { cp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

// R1c: 라이브러리의 단계 목록과 동작 목록은 한 요청 안에서 이미 읽은 에셋, 단계 연결, 기준 판, 동작 목록을 다시 씁니다.
// 결과는 단계마다 따로 열거나 옛 기준 동작을 따로 셀 때와 같아야 합니다.
const reads = vi.hoisted(() => [] as string[])
const opened = vi.hoisted(() => [] as string[])
vi.mock('../../src/core/fsx', async (original) => {
  const real = await original<typeof import('../../src/core/fsx')>()
  return { ...real, readJson: (path: string) => { reads.push(path); return real.readJson(path) } }
})
vi.mock('../../src/core/asset', async (original) => {
  const real = await original<typeof import('../../src/core/asset')>()
  return { ...real, openAsset: (...args: Parameters<typeof real.openAsset>) => { opened.push(args[1]); return real.openAsset(...args) } }
})

const { openAsset } = await import('../../src/core/asset')
const { importPicture } = await import('../../src/core/importPicture')
const { openLibrary } = await import('../../src/core/library')
const { blankImage, encodePng, setPixel } = await import('../../src/core/png')
const { StageStore } = await import('../../src/core/stage')
const { createKindAsset } = await import('../../src/core/stages/kinds')
const { createMotion, keepMotionSource, listMotions, oldBaseMotions } = await import('../../src/core/stages/motions')
const { listStages, openStage, versionRef } = await import('../../src/core/stages/state')
const { DARK, RED, tempDir, tempLibrary } = await import('./helpers')
type PixelDocument = import('../../src/core/methods/pixel/document').PixelDocument

const count = (part: string): number => reads.filter((path) => path.endsWith(part)).length

/** The view without the time it was worked out, which differs on every open. */
const comparable = (value: unknown): unknown => JSON.parse(JSON.stringify(value, (key, v: unknown) => key === 'checkedAt' ? undefined : v))

async function character() {
  const lib = await tempLibrary()
  const temp = await tempDir()
  const image = blankImage(16, 16)
  for (let y = 4; y < 12; y++) for (let x = 5; x < 11; x++) setPixel(image, x, y, DARK)
  await writeFile(join(temp, 'base.png'), encodePng(image))
  const { assetId } = await importPicture(lib, join(temp, 'base.png'), { name: '인형', palette: [DARK, RED] })
  return { lib, assetId, temp }
}

describe('R1c 단계 목록: 에셋과 단계 연결을 한 번 읽음', () => {
  it('목록의 단계마다 따로 연 것과 같은 화면을 주고, 에셋과 라이브러리 정보는 한 번만 읽습니다', async () => {
    const { lib, assetId, temp } = await character()
    // 같은 라이브러리 두 벌: 한 벌은 목록으로, 다른 벌은 단계마다 따로 엶(처음 열 때 만드는 작업본까지 같아야 함).
    const copy = join(temp, 'copy')
    await cp(lib.root, copy, { recursive: true })
    reads.length = 0
    opened.length = 0
    const listed = await listStages({ root: lib.root, assetId })
    // 고치기 전에는 단계마다 에셋과 라이브러리를 두 번 더 열었습니다(단계 4개면 9번).
    expect(listed.stages.length).toBeGreaterThan(1)
    expect(opened.filter((id) => id === assetId)).toHaveLength(1)
    expect(count('library.json')).toBe(1)
    const one = await Promise.all(listed.graph.stages.map(({ id }) => openStage({ root: copy, assetId, stageId: id })))
    expect(comparable(listed.stages)).toEqual(comparable(one))
    const drafts = async (root: string) => {
      const asset = await openAsset(await openLibrary(root), assetId)
      return Promise.all(listed.graph.stages.map(({ id }) => new StageStore(asset, id).hasDraft()))
    }
    expect(await drafts(lib.root)).toEqual(await drafts(copy))
  })

  it('자체 단계 연결을 쓰는 방식(칠하기)도 목록과 따로 연 화면이 같습니다', async () => {
    const lib = await tempLibrary()
    const settings = { kind: 'item', item: { size: 16, held: false, madeFor: null } } as const
    const { asset } = await createKindAsset({ root: lib.root, name: '물약', request: '작은 물약', gameId: null, method: 'paint', settings })
    const assetId = asset.meta.assetId
    const temp = await tempDir()
    const copy = join(temp, 'copy')
    await cp(lib.root, copy, { recursive: true })
    reads.length = 0
    opened.length = 0
    const listed = await listStages({ root: lib.root, assetId })
    expect(opened.filter((id) => id === assetId)).toHaveLength(1)
    expect(count('library.json')).toBe(1)
    const one = await Promise.all(listed.graph.stages.map(({ id }) => openStage({ root: copy, assetId, stageId: id })))
    expect(comparable(listed.stages)).toEqual(comparable(one))
  })
})

describe('R1c 동작 목록: 동작 목록과 기준 판을 한 요청 안에서 다시 씀', () => {
  async function motions() {
    const { lib, assetId } = await character()
    const target = { root: lib.root, assetId }
    const asset = await openAsset(lib, assetId)
    const base = new StageStore<PixelDocument>(asset, '04-touch')
    await base.commitVersion('human')
    const first = await base.latestVersion()
    const made: Record<string, string> = {}
    for (const name of ['걷기', '뛰기', '서기']) {
      const { stageId } = await createMotion(target, { name, description: `${name} 동작`, frameCount: 1, loop: false })
      const stage = new StageStore<PixelDocument>(await openAsset(lib, assetId), stageId)
      await stage.createDraft(first!.document, 'human', { inputs: [versionRef(asset, first!)], startedFrom: null })
      await stage.commitVersion('human')
      made[name] = stageId
    }
    // 새 기준(손질 2판).
    const draft = await base.readDraft()
    const changed = structuredClone(draft.document)
    changed.palette = [...changed.palette, '#ffffff']
    await base.replaceDraft(changed, 'human', draft.origin ?? { inputs: [], startedFrom: null }, draft)
    await base.commitVersion('human')
    const second = (await base.latestVersion())!
    const fresh = await openAsset(lib, assetId)
    // 걷기: 새 기준으로 다시 지은 작업본이 확인을 기다림. 뛰기: 옛 기준 그대로 쓰기. 서기: 아직 옛 기준.
    const walk = new StageStore<PixelDocument>(fresh, made['걷기'])
    const walkDraft = await walk.readDraft()
    await walk.replaceDraft(second.document, 'human', { inputs: [versionRef(fresh, second)], startedFrom: null }, walkDraft)
    await keepMotionSource({ ...target, stageId: made['뛰기'] })
    return { lib, assetId, target, made }
  }

  it('작업본의 앞 판 변경과 확정 판의 옛 기준을 따로 판단하고, 옛 기준 동작은 따로 센 것과 같습니다', async () => {
    const { lib, assetId, target } = await motions()
    const list = await listMotions(target)
    const changed = Object.fromEntries(list.motions.map(({ name, upstreamChanged }) => [name, upstreamChanged]))
    expect(changed).toEqual({ 걷기: false, 뛰기: true, 서기: true })
    const old = await oldBaseMotions(await openAsset(lib, assetId))
    expect(old.map(({ label, rebuilt }) => [label, rebuilt])).toEqual([['걷기', true], ['서기', false]])
    expect(list.oldBase).toEqual({ names: old.map(({ label }) => label), toBuild: ['서기'] })
  })

  it('한 요청에서 동작 설정, 동작 작업본, 기준 단계의 최신 판을 한 번씩만 읽습니다', async () => {
    const { target, made } = await motions()
    reads.length = 0
    await listMotions(target)
    for (const stageId of Object.values(made)) {
      expect(count(`${stageId}/motion.json`)).toBe(1)
      expect(count(`${stageId}/draft.json`)).toBe(1)
    }
    expect(count('04-touch/versions/v2.json')).toBe(1)
  })

  it('따로 센 옛 기준 동작은 그때 디스크에 있는 것을 다시 읽습니다', async () => {
    const { lib, assetId, target, made } = await motions()
    expect((await oldBaseMotions(await openAsset(lib, assetId))).map(({ label }) => label)).toEqual(['걷기', '서기'])
    await keepMotionSource({ ...target, stageId: made['서기'] })
    expect((await oldBaseMotions(await openAsset(lib, assetId))).map(({ label }) => label)).toEqual(['걷기'])
    await rm(join((await openAsset(lib, assetId)).dir, 'stages', made['걷기'], 'draft.json'))
    expect((await oldBaseMotions(await openAsset(lib, assetId))).map(({ label, rebuilt }) => [label, rebuilt])).toEqual([['걷기', false]])
  })
})
