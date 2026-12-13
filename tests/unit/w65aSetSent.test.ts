import { describe, expect, it } from 'vitest'
import { createEffectSet, effectSetView, listEffectSets, setPhaseEffect } from '../../src/core/effectSets'
import { sendEffectSet } from '../../src/core/sendEffects'
import { assetIncludedIn, summarizeAssets } from '../../src/core/summary'
import { setSentText } from '../../src/shared/effectSets'
import type { AssetRow, LibraryView } from '../../src/shared/api'
import type { StageView } from '../../src/shared/stages'
import { switchPick, unsentVersions } from '../../src/renderer/library/libraryModel'
import { tempLibrary } from './helpers'

async function sentSet() {
  const lib = await tempLibrary()
  const setId = await createEffectSet(lib, { template: 'fireball', name: '불덩이' })
  const view = await effectSetView(lib, setId)
  const entries = view.phases.flatMap((p) => p.ref ? [{ assetId: p.ref.assetId, version: p.ref.version }] : [])
  return { lib, setId, view, entries }
}

describe('W65a 스킬 그림 묶음 보낸 기록', () => {
  it('묶음을 보내면 묶음 화면과 목록이 같은 「보냄」을 읽고, 단계를 바꾸면 「그 뒤 고친 것 있음」', async () => {
    const { lib, setId, view, entries } = await sentSet()
    expect(view.sent).toBeNull()
    expect(setSentText(view.sent)).toBe('안 보냄')
    await expect(sendEffectSet(lib, setId, entries, null)).resolves.toMatchObject({ state: 'sent', exportVersion: 1 })

    const after = await effectSetView(lib, setId)
    expect(after.sent).toMatchObject({ exportVersion: 1, current: true })
    expect(setSentText(after.sent)).toBe('1번째 보냄')
    expect((await listEffectSets(lib))[0].sent).toMatchObject({ exportVersion: 1, current: true })

    const changed = await setPhaseEffect(lib, setId, 'hit', null)
    expect(changed.sent).toMatchObject({ exportVersion: 1, current: false })
    expect(setSentText(changed.sent)).toBe('1번째 보냄 · 그 뒤 고친 것 있음')
  })

  it('묶음 view는 구성품을 만든 게임을 알려 보내기 창이 미리 고르게 한다', async () => {
    const lib = await tempLibrary('belltower')
    const setId = await createEffectSet(lib, { template: 'fireball', name: '불덩이', gameId: 'belltower' })
    expect((await effectSetView(lib, setId)).gameId).toBe('belltower')
  })
})

describe('W65a 묶음·타일셋에 들어간 항목은 따로 보내지 않음', () => {
  it('요약과 재질·이펙트 상세가 「들어감」을 필드로 안다', async () => {
    const { lib, view } = await sentSet()
    const member = view.phases[0].ref!.assetId
    const rows = await summarizeAssets(lib)
    const row = rows.find((r) => r.assetId === member)!
    expect(row.includedIn).toEqual(['묶음 불덩이 안'])
    expect(row.exportText).toBe('묶음 불덩이 안 · 따로 보낼 필요 없음')
    expect(await assetIncludedIn(lib, member)).toEqual(['묶음 불덩이 안'])
  })

  it('「안 보낸 판 보내기」는 들어간 항목을 빼고 나머지만 보낸다', () => {
    const row = (assetId: string, includedIn?: string[]): AssetRow => ({
      assetId, name: assetId, kindLabel: '', methodLabel: '', stageLabel: '', migrationState: null, stateText: '', exportText: '',
      exportDate: null, preview: null, previewSize: null, problem: null, ...(includedIn && { includedIn })
    })
    const library: LibraryView = { root: '/lib', name: '시험', libraryId: 'x', assets: [row('torch'), row('stone', ['타일셋 돌바닥에 들어감']), row('spark', ['묶음 불덩이 안'])] }
    const stage = { def: { id: '04-touch' }, versions: [{ version: 1, exported: false }] } as unknown as StageView
    const views = new Map(library.assets.map((a) => [a.assetId, [stage]]))
    const exportStages = new Map(library.assets.map((a) => [a.assetId, '04-touch']))
    expect(unsentVersions(library, views, exportStages).map((u) => u.assetId)).toEqual(['torch'])
  })
})

describe('W65a 새 에셋: 종류나 만드는 법을 바꾸면 요청 글을 비움', () => {
  it('소품 요청 글은 값 이펙트로 넘어가지 않는다', () => {
    const prop = { kind: 'prop' as const, effectMode: 'frames' as const, name: '벽 횃불', request: '벽에 거는 횃불' }
    expect(switchPick(prop, { kind: 'effect' })).toEqual({ kind: 'effect', effectMode: 'frames', name: '', request: '' })
    const effect = { kind: 'effect' as const, effectMode: 'frames' as const, name: '불꽃', request: '푸른 불꽃' }
    expect(switchPick(effect, { effectMode: 'values' })).toMatchObject({ effectMode: 'values', name: '', request: '' })
    expect(switchPick(effect, { kind: 'effect' })).toEqual(effect)
  })
})
