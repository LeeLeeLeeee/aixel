// W91 start: 라이브러리 시안에서 시작할 때 원래 캐릭터의 몸 틀·방향 세트(④), 같은 이름 동작 원본 메뉴 글자(⑤).
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { writeJsonAtomic } from '../../src/core/fsx'
import { libraryPaths, openLibrary, type Library } from '../../src/core/library'
import { openAsset } from '../../src/core/asset'
import { blankImage, encodePng, setPixel } from '../../src/core/png'
import { addMannequin, addPartRig, appendDesignCandidates, createCharacter, listStages, pickCandidate } from '../../src/core/stages'
import { createKindAsset } from '../../src/core/stages/kinds'
import { listLibraryDesigns } from '../../src/core/stages/libraryDesigns'
import { remakeWithCurrentProfile } from '../../src/core/stages/remakeCharacter'
import { startBodyOf } from '../../src/shared/bodyPlan'
import { twinWords } from '../../src/renderer/stage/pickCards'
import { bodyChoices, startBodyValue } from '../../src/renderer/library/NewAssetScreen'
import type { BodyPlanList } from '../../src/shared/mannequinLibrary'
import { RED, tempLibrary } from './helpers'

function picture(color: string): Uint8Array {
  const image = blankImage(40, 48)
  for (let y = 8; y < 44; y++) for (let x = 12; x < 28; x++) setPixel(image, x, y, color)
  return encodePng(image)
}

async function topProfile(lib: Library, version: number, referenceHeight: number): Promise<void> {
  await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'g.json'), {
    schemaVersion: 1, gameId: 'g', version, view: 'top', camera: 'top-down', tileSize: null, palette: null,
    style: null, referenceHeight, characters: [], items: []
  })
}

describe('W91 ④ 시작할 캐릭터의 몸 틀과 방향 세트', () => {
  it('몸 틀 종류와 모형 단계, 방향 세트만 가져온다', () => {
    expect(startBodyOf({ partRig: 'biped', mannequin: true, directionSet: 'top-down' })).toEqual({ partRig: 'biped', mannequin: true, directionSet: 'top-down' })
    // 부위 리그 없이 모형만 더한 사람형: 새 캐릭터는 그 몸 틀의 두발 리그로 만든다.
    expect(startBodyOf({ bodyPlan: { id: 'humanoid', version: 1 }, mannequin: true })).toEqual({ partRig: 'biped', mannequin: true })
    // 리뷰 5: 두발 캐릭터가 쓰는 라이브러리 몸 틀(M13e 이 캐릭터용 몸 틀, 날개를 더한 것 등)은 그 판 그대로 따라간다.
    expect(startBodyOf({ partRig: 'biped', bodyPlan: { id: 'tori-body', version: 2 }, mannequin: true })).toEqual({ bodyPlan: { id: 'tori-body', version: 2 }, mannequin: true })
    expect(startBodyOf({ partRig: 'custom', bodyPlan: { id: 'fish', version: 1 } })).toEqual({ bodyPlan: { id: 'fish', version: 1 }, mannequin: false })
    expect(startBodyOf({ partRig: 'custom' })).toEqual({ partRig: 'custom', mannequin: false })
    expect(startBodyOf({})).toEqual({ mannequin: false })
  })

  it('라이브러리 시안 목록이 캐릭터의 몸 틀을 함께 주고, 다른 종류는 주지 않는다', async () => {
    const lib = await tempLibrary()
    await topProfile(lib, 1, 40)
    const { asset: tori } = await createCharacter(lib.root, { name: '토리', request: '도토리', gameId: 'g', partRig: 'biped', mannequin: true, directionSet: 'top-down' })
    const { asset: plain } = await createCharacter(lib.root, { name: '맨몸', request: '몸 틀 없음', gameId: 'g' })
    const { asset: item } = await createKindAsset({ root: lib.root, name: '풀밭', request: '풀밭', gameId: null,
      settings: { kind: 'material', material: { tileSize: 16, view: 'top-down', repeat: 'both', variants: 1 } } })
    for (const asset of [tori, plain, item]) {
      await appendDesignCandidates({ root: lib.root, assetId: asset.meta.assetId, stageId: '01-design' }, [{ bytes: picture(RED), tool: 'codex' }])
    }
    const listed = await listLibraryDesigns(lib.root)
    const of = (assetId: string) => listed.find((row) => row.assetId === assetId)
    expect(of(tori.meta.assetId)?.body).toEqual({ partRig: 'biped', mannequin: true, directionSet: 'top-down' })
    expect(of(plain.meta.assetId)?.body).toEqual({ mannequin: false })
    expect(of(item.meta.assetId)).toBeDefined()
    expect(of(item.meta.assetId)?.body).toBeUndefined()
  })

  it('모형 없이 리그를 더한 쿼터뷰는 신장만 바뀌어도 기존 07 방향을 유지한다', async () => {
    const lib = await tempLibrary()
    const profile = (version: number, referenceHeight: number) => writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'g.json'), {
      schemaVersion: 1, gameId: 'g', version, view: 'top', camera: 'quarter', tileSize: null, palette: null,
      style: null, referenceHeight, characters: [], items: []
    })
    await profile(4, 48)
    const input = { name: '게', request: '붉은 게', gameId: 'g', directionSet: 'quarter' } as const
    const { asset: old } = await createCharacter(lib.root, input)
    const target = { root: lib.root, assetId: old.meta.assetId, stageId: '01-design' }
    const [candidate] = await appendDesignCandidates(target, [{ bytes: picture(RED), tool: 'codex' }])
    await pickCandidate(target, candidate.id)
    await addPartRig(target)
    await profile(5, 40)
    const made = await remakeWithCurrentProfile(lib.root, old.meta.assetId)
    const asset = await openAsset(lib, made.assetId)
    expect(asset.meta).toMatchObject({ partRig: 'custom', directionSet: 'quarter', profile: { version: 5 } })
    expect(asset.meta.mannequin).toBeUndefined()
    expect((await listStages({ ...target, assetId: made.assetId })).graph.stages.map(({ id }) => id)).toContain('07-directions')
    await expect(createCharacter(lib.root, { ...input, partRig: 'custom' })).rejects.toThrow(/모형 단계/)
  })

  it.each(['side', 'quarter'] as const)('새 게임 시점이 %s여도 원본 탑다운 시점과 방향을 이어받는다', async (camera) => {
    const lib = await tempLibrary()
    await topProfile(lib, 4, 48)
    const { asset: old } = await createCharacter(lib.root, { name: '토리', request: '도토리', gameId: 'g', partRig: 'biped', mannequin: true, directionSet: 'top-down' })
    const target = { root: lib.root, assetId: old.meta.assetId, stageId: '01-design' }
    const [candidate] = await appendDesignCandidates(target, [{ bytes: picture(RED), tool: 'codex' }])
    await pickCandidate(target, candidate.id)
    await writeJsonAtomic(join(libraryPaths.profiles(lib.root), 'g.json'), {
      schemaVersion: 1, gameId: 'g', version: 5, view: camera === 'side' ? 'side' : 'top', camera,
      tileSize: null, palette: null, style: null, referenceHeight: 40, characters: [], items: []
    })
    const made = await remakeWithCurrentProfile(lib.root, old.meta.assetId)
    const asset = await openAsset(lib, made.assetId)
    expect(asset.meta).toMatchObject({ partRig: 'biped', mannequin: true, profile: { gameId: 'g', version: 5 } })
    expect(asset.meta).toMatchObject({ viewpoint: 'top-down', directionSet: 'top-down' })
    expect(made.note).not.toContain('방향 세트는 빼고')
  })

  it('지금 기준으로 새로 만들기: 모형만 더한 사람형 캐릭터도 몸 틀·모형·방향 세트를 가지고 새로 만든다', async () => {
    const lib = await tempLibrary()
    await topProfile(lib, 4, 48)
    const { asset: old } = await createCharacter(lib.root, { name: '토리', request: '도토리', gameId: 'g', directionSet: 'top-down' })
    const target = { root: lib.root, assetId: old.meta.assetId, stageId: '01-design' }
    // 단계 화면의 「모형 단계 더하기」: 부위 리그 없이 사람형 몸 틀만 이름 짓는다.
    await addMannequin(target, { id: 'humanoid', version: 1 })
    const [candidate] = await appendDesignCandidates(target, [{ bytes: picture(RED), tool: 'codex' }])
    await pickCandidate(target, candidate.id)
    await topProfile(lib, 5, 40)

    const made = await remakeWithCurrentProfile(lib.root, old.meta.assetId)
    const asset = await openAsset(await openLibrary(lib.root), made.assetId)
    expect(asset.meta).toMatchObject({ partRig: 'biped', mannequin: true, directionSet: 'top-down' })
    expect(asset.meta.bodyPlan).toBeUndefined()
  })
})

describe('W91 리뷰 1 몸 틀 칸의 옛 판', () => {
  const list = (version: number): BodyPlanList => ({ documents: [], examples: [], items: [
    { id: 'wing-body', label: '날개 몸', builtIn: false, version, confirmed: { label: '날개 몸', parts: 12 }, parts: 12, from: null, problem: null, unreadable: [] } as unknown as BodyPlanList['items'][number]
  ] })
  it('시안 캐릭터가 쓰는 1판이 목록에 없으면(2판만 있음) 그 1판을 몸 틀 칸에 둔다', () => {
    const start = startBodyOf({ partRig: 'custom', bodyPlan: { id: 'wing-body', version: 1 }, mannequin: true })
    const value = startBodyValue(start)
    expect(value).toBe('plan:wing-body@1')
    const choice = bodyChoices(list(2), undefined, start.bodyPlan).find((c) => c.value === value)
    expect(choice).toMatchObject({ partRig: 'custom', bodyPlan: { id: 'wing-body', version: 1 }, label: '날개 몸 1판 (라이브러리)' })
    // 목록에 같은 판이 있으면 한 번만.
    expect(bodyChoices(list(1), undefined, { id: 'wing-body', version: 1 }).filter((c) => c.value === 'plan:wing-body@1')).toHaveLength(1)
  })
})

describe('W91 ⑤ 같은 이름 동작 원본', () => {
  const walk = (id: string, more: { version?: number; madeFor?: string; confirmedAt?: string } = {}) => ({ id, version: 1, ...more })
  const label = '내 동작 · 걷기 · 6컷'

  it('월일과 시각이 같은 다른 해의 동작은 연도로 구별한다', () => {
    const rows = [2025, 2026].map((year) => ({ label, option: walk(String(year), { confirmedAt: new Date(year, 11, 18).toISOString() }) }))
    expect(twinWords(rows)).toEqual(['2025년 12월 18일', '2026년 12월 18일'])
  })

  it('판을 붙인 이름이 구분자가 든 원래 이름과 겹치지 않는다', () => {
    const rows = [{ label, option: walk('a') }, { label, option: walk('b', { version: 2 }) }, { label: `${label} · 1판`, option: walk('c') }]
    const words = twinWords(rows)
    expect(new Set(rows.map(({ label }, i) => words[i] ? `${label} · ${words[i]}` : label)).size).toBe(3)
    expect(words[2]).toBe('')
  })

  it('같은 글자가 둘 이상일 때만 판, 캐릭터, 날짜, 시각, ID 앞부분 중 가르는 것을 붙인다', () => {
    // 하나뿐이면 그대로.
    expect(twinWords([{ label, option: walk('a') }, { label: '새 동작 · 걷기' }])).toEqual(['', ''])
    expect(twinWords([{ label, option: walk('a') }, { label, option: walk('b', { version: 2 }) }])).toEqual(['1판', '2판'])
    expect(twinWords([{ label, option: walk('a', { madeFor: '토리' }) }, { label, option: walk('b', { madeFor: '토리 새판' }) }])).toEqual(['토리', '토리 새판'])
    // 토리 3단계: 둘 다 1판, 만든 캐릭터 없음, 날짜만 다름.
    const older = new Date(2026, 11, 12, 9, 30).toISOString()
    const today = new Date(2026, 11, 18, 14, 5).toISOString()
    expect(twinWords([{ label, option: walk('a', { confirmedAt: older }) }, { label, option: walk('b', { confirmedAt: today }) }])).toEqual(['12월 12일', '12월 18일'])
    const later = new Date(2026, 11, 18, 16, 40).toISOString()
    expect(twinWords([{ label, option: walk('a', { confirmedAt: today }) }, { label, option: walk('b', { confirmedAt: later }) }])).toEqual(['12월 18일 14:05', '12월 18일 16:40'])
    expect(twinWords([{ label, option: walk('walk-aaaa1', { confirmedAt: today }) }, { label, option: walk('walk-bbbb2', { confirmedAt: today }) }])).toEqual(['walk-a', 'walk-b'])
    // 다른 글자의 줄과 기본 동작 줄은 그대로.
    expect(twinWords([{ label, option: walk('a') }, { label: '내 동작 · 뛰기 · 6컷', option: walk('b') }, { label, option: walk('c', { version: 3 }) }])).toEqual(['1판', '', '3판'])
  })
})
