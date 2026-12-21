// W84 써 보기 고침 · aixel 덮개 흐름: 말로 설명한 위 재질의 덮개는 재질부터, 16조각 요청 글은 새 에셋 요청 글에서,
// 빈 곳을 칠한 견본은 실패 문구와 오류 이름이 같다.
import { unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import * as fsx from '../../src/core/fsx'
import type { AssetInputChoice } from '../../src/shared/assetInputs'
import { EDGE_ASK_TEXT, emptyEdgeAsk } from '../../src/shared/tileEdgeAsk'
import type { KindAssetRequest } from '../../src/shared/kinds'
import type { CoverPlan, TilesetSettings } from '../../src/shared/tileKinds'
import { listAssetIds } from '../../src/core/library'
import { openAsset, type AssetHandle } from '../../src/core/asset'
import { causeWords, legacyErrorCode } from '../../src/core/errorCauses'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { StageStore } from '../../src/core/stage'
import { openStage } from '../../src/core/stages'
import { readEdgeAsk, saveEdgePrep } from '../../src/core/stages/edgePieces'
import { createKindAsset, readCoverPlan } from '../../src/core/stages/kinds'
import { pixelDocument } from '../../src/core/stages/pictures'
import { coverFirst, coverMaterialSettings } from '../../src/renderer/library/coverFirst'
import { buildTile, EMPTY_TILE } from '../../src/renderer/library/TileFields'
import { tempLibrary } from './helpers'

async function material(root: string, name: string, coverPlan?: CoverPlan): Promise<AssetInputChoice> {
  const { asset } = await createKindAsset({ root, name, request: name, gameId: null, coverPlan,
    settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
  const stage = new StageStore(asset, '05-material')
  const image = blankImage(16, 16)
  for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) setPixel(image, x, y, (x + y) % 5 ? '#e8c878' : '#d0a858')
  await stage.replaceDraft(pixelDocument(16, 16, ['#e8c878', '#d0a858'], await asset.blobs.put(encodePng(image), 'png')), 'human', { inputs: [], startedFrom: null }, null)
  await stage.commitVersion('human')
  const result = (await stage.latestVersion())!
  const { assetId } = asset.meta
  return { slot: 'upper', assetId, version: { assetId, stageId: '05-material', version: result.version, hash: result.documentHash } }
}

async function cover(request: string): Promise<AssetHandle> {
  const lib = await tempLibrary()
  const upper = await material(lib.root, '모래')
  const settings: TilesetSettings = { tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'empty' } }
  const { asset } = await createKindAsset({ root: lib.root, name: '모래 덮개', request, gameId: null, settings: { kind: 'tileset', tileset: settings }, assetInputs: [upper] })
  await openStage({ root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' })
  return asset
}

describe('W84 덮개 흐름', () => {
  it('말로 설명한 위 재질 + 빈 곳만 재질부터 만든다 (같은 크기·시점의 재질 하나)', () => {
    const base = { tileSize: 24, view: 'side', layout: 16 } as const
    const words = { ...base, upper: { source: 'words', description: '푸른 물' }, lower: { source: 'empty' } } satisfies TilesetSettings
    expect(coverFirst(words)?.upper.description).toBe('푸른 물')
    expect(coverFirst({ ...words, lower: { source: 'words', description: '모래' } })).toBeNull()
    expect(coverFirst({ ...words, upper: { source: 'asset', assetId: 'a' } })).toBeNull()
    expect(coverFirst(null)).toBeNull()
    expect(coverMaterialSettings(words)).toEqual({ kind: 'material', material: { tileSize: 24, view: 'side', repeat: 'both', variants: 1 } })
  })

  async function plannedCover() {
    const lib = await tempLibrary()
    const plan = { tileSize: 16, view: 'top-down', layout: 16, name: '모래 덮개', request: '모래섬', gameId: null } satisfies CoverPlan
    const upper = await material(lib.root, '모래', plan)
    const source = await openAsset(lib, upper.assetId)
    const input = { root: lib.root, gameId: null, name: plan.name, request: plan.request, coverPlan: plan,
      settings: { kind: 'tileset', tileset: { tileSize: 16, view: 'top-down', layout: 16, upper: { source: 'asset', assetId: upper.assetId }, lower: { source: 'empty' } } },
      assetInputs: [upper] } satisfies KindAssetRequest
    return { lib, source, input, upper, plan }
  }

  it('덮개 공개 직후 완료 기록에 실패해도 다시 열면 중복 생성할 수 없다', async () => {
    const { lib, source, input } = await plannedCover()
    const write = fsx.writeJsonAtomic
    const marker = join(source.dir, 'cover-plan.json')
    const fail = vi.spyOn(fsx, 'writeJsonAtomic').mockImplementation(async (path, data, hooks) => {
      if (path === marker && (await listAssetIds(lib)).length > 1) throw new Error('공개 직후 중단')
      await write(path, data, hooks)
    })
    try {
      const { asset } = await createKindAsset(input)
      expect(await fsx.readJson(marker)).toMatchObject({ pendingAssetId: asset.meta.assetId })
    } finally {
      fail.mockRestore()
    }
    expect(await readCoverPlan(await openAsset(lib, source.meta.assetId))).toBeUndefined()
    await expect(createKindAsset(input)).rejects.toThrow(/이미 만들었습니다/)
    expect(await listAssetIds(lib)).toHaveLength(2)
  })

  it('예정 ID를 기록한 직후 중단하면 덮개가 공개되지 않고 다시 만들 수 있다', async () => {
    const { lib, source, input, plan } = await plannedCover()
    const write = fsx.writeJsonAtomic
    const marker = join(source.dir, 'cover-plan.json')
    const fail = vi.spyOn(fsx, 'writeJsonAtomic').mockImplementation(async (path, data, hooks) => {
      await write(path, data, hooks)
      if (path === marker) throw new Error('공개 전 중단')
    })
    try {
      await expect(createKindAsset(input)).rejects.toThrow('공개 전 중단')
    } finally {
      fail.mockRestore()
    }
    expect(await listAssetIds(lib)).toEqual([source.meta.assetId])
    expect(await readCoverPlan(await openAsset(lib, source.meta.assetId))).toEqual(plan)
    await createKindAsset(input)
    expect(await readCoverPlan(source)).toBeUndefined()
    expect(await listAssetIds(lib)).toHaveLength(2)
  })

  it('앱에만 남은 옛 계획도 처음 쓸 때 재질에 기록하고 다른 창의 재생성을 막는다', async () => {
    const { lib, source, input } = await plannedCover()
    await unlink(join(source.dir, 'cover-plan.json'))
    expect(await readCoverPlan(source)).toBeNull()
    await expect(createKindAsset(input)).rejects.toThrow(/계획이 바뀌었거나/)
    const legacy = { ...input, legacyCoverPlan: true } as const
    await createKindAsset(legacy)
    expect(await readCoverPlan(source)).toBeUndefined()
    await expect(createKindAsset(legacy)).rejects.toThrow(/이미 만들었습니다/)
    expect(await listAssetIds(lib)).toHaveLength(2)
  })

  it('덮개 생성이 실패하면 계획을 남기고, 두 창에서 다시 눌러도 한 번만 만든다', async () => {
    const { lib, plan, upper, source, input } = await plannedCover()
    await expect(createKindAsset({ ...input, assetInputs: [{ ...upper, version: { ...upper.version, hash: 'wrong' } }] })).rejects.toThrow(/해시/)
    expect(await readCoverPlan(source)).toEqual(plan)
    const done = await Promise.allSettled([createKindAsset(input), createKindAsset(input)])
    expect(done.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(await readCoverPlan(source)).toBeUndefined()
    expect(await listAssetIds(lib)).toHaveLength(2)
  })

  it('16조각 요청 글은 새 에셋 요청 글에서 시작하고, 비면 재질을 말하지 않는 기본값', async () => {
    expect(emptyEdgeAsk(16, '').text).toBe(EDGE_ASK_TEXT)
    expect(EDGE_ASK_TEXT).not.toMatch(/풀|돌/)
    const asset = await cover('물결 가장자리, 바깥은 투명')
    const target = { root: asset.lib.root, assetId: asset.meta.assetId }
    expect((await readEdgeAsk(target))!.file.text).toBe('물결 가장자리, 바깥은 투명')
    // A 요청 준비 change saves the file; the text then is the person's.
    await saveEdgePrep(target, (await readEdgeAsk(target))!.file.band, '고친 글')
    expect((await readEdgeAsk(target))!.file.text).toBe('고친 글')
  })

  it('빈 곳을 칠한 견본: 실패 문구와 오류 목록의 이름이 같다', () => {
    const raw = '빈 곳 자리에 칠한 칸이 320개 있습니다. 빈 곳은 투명하게 비워 주세요. 디자인을 다시 요청하세요.'
    const code = legacyErrorCode(raw)
    expect(code).toBe('empty-painted')
    expect(raw.startsWith(causeWords(code, true, false).label.replace(/있습니다$/, ''))).toBe(true)
  })
})

describe('W84 rfcover · 새 빈 곳 덮개는 16장만', () => {
  const layoutOf = (form: Partial<typeof EMPTY_TILE>) => {
    const built = buildTile('tileset', { ...EMPTY_TILE, size: '16', upper: '풀', lower: '물', ...form }, null, null)
    return built.settings.kind === 'tileset' ? built.settings.tileset.layout : null
  }

  it('47장을 골라 두어도 아래쪽이 빈 곳이면 16장으로 만든다', () => {
    expect(layoutOf({ view: 'top-down', layout: 47, lowerMode: 'empty' })).toBe(16)
    // 옆뷰의 아래쪽 처음 값은 빈 곳이다.
    expect(layoutOf({ view: 'side', layout: 47 })).toBe(16)
  })

  it('아래쪽이 재질이면 고른 47장 그대로', () => {
    expect(layoutOf({ view: 'top-down', layout: 47, lowerMode: 'material' })).toBe(47)
    expect(layoutOf({ view: 'side', layout: 47, lowerMode: 'material' })).toBe(47)
  })
})
