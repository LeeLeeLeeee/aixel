import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import materialPattern from '../../resources/rules/materialPattern.json'
import { effectSettingsProblem } from '../../src/shared/kinds'
import type { StageCheck, StageDefaults, StageView } from '../../src/shared/stages'
import { ChecksCard } from '../../src/renderer/stage/Cards'
import { WallMaterialNotice } from '../../src/renderer/stage/MaterialPatternNotice'
import { EMPTY_KIND_FORM, KindFields } from '../../src/renderer/library/KindFields'
import { EMPTY_TILE, TileFields } from '../../src/renderer/library/TileFields'
import { mapTabStatus, regionRequest } from '../../src/renderer/workspace/TileWorkspace'

// W99 g3: 벽·작은 안내 (verify-b B03·B04·B07·B17·B18).

const shown = (element: React.ReactElement): string => renderToStaticMarkup(element).replaceAll('<!-- -->', '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ')

describe('W99 g3 B18 이펙트 컷 수는 「컷」 한 이름으로 한 곳에만', () => {
  const effect = { frameWidth: 32, frameHeight: 32, frameCount: 6, durationMs: 100, loop: true }
  it('컷 수·컷 크기·한 컷 시간 오류가 「프레임」 없이 「컷」으로 말한다', () => {
    expect(effectSettingsProblem({ ...effect, frameCount: 0 })).toBe('컷 수는 1부터 64까지로 적어 주세요.')
    expect(effectSettingsProblem({ ...effect, frameWidth: 4 })).toBe('컷 가로와 세로는 8부터 256칸까지로 적어 주세요.')
    expect(effectSettingsProblem({ ...effect, durationMs: 5 })).toBe('한 컷 시간은 20부터 60000ms까지로 적어 주세요.')
  })
  it('이펙트 설정 칸 아래에는 오류를 다시 쓰지 않는다(아래 막대 한 곳)', () => {
    const text = shown(h(KindFields, { kind: 'effect', form: { ...EMPTY_KIND_FORM, frameCount: '0' }, onChange: () => {}, profile: null, characters: [] }))
    expect(text).toContain('컷 수')
    expect(text).not.toMatch(/1부터 64/)
  })
})

describe('W99 g3 B07 알림 수는 실제 지적만 센다', () => {
  const notice = (ok: boolean): StageCheck => ({ id: 'stray', label: '떨어진 점', level: 'notice', ok, amount: ok ? '0칸' : '3칸', text: '' }) as StageCheck
  const block: StageCheck = { id: 'size', label: '크기', level: 'block', ok: true, amount: '96×384', text: '' } as StageCheck
  const stage = (checks: StageCheck[]): StageView => ({
    def: { id: '05-door', label: '마무리', candidates: false }, draft: { documentHash: 'h' },
    checks: { subject: { kind: 'draft' }, documentHash: 'h', checkedAt: '', checks }
  }) as unknown as StageView
  const card = (checks: StageCheck[], folded = false) =>
    shown(h(ChecksCard, { stage: stage(checks), selected: null, onSelect: () => {}, recheck: null, folded, inTodo: false }))
  it('통과한 알림(떨어진 점 0칸)은 「알림 1개」가 아니라 통과 목록에 선다', () => {
    const text = card([block, notice(true)])
    expect(text).not.toContain('알림 1개')
    expect(text).toContain('알림 0개')
    expect(text).toContain('알림 통과 · 떨어진 점 0칸')
  })
  it('접힌 줄도 통과한 알림을 알림으로 세지 않는다', () => {
    expect(card([block, notice(true)], true)).not.toContain('알림 1개')
  })
  it('지적이 있는 알림은 그대로 센다', () => {
    expect(card([block, notice(false)])).toContain('알림 1개')
  })
})

describe('W99 g3 B03 벽 세트 시점은 게임 제작 시점을 따른다고 말한다', () => {
  it('고정된 시점 옆에 「게임 제작 시점 따름」', () => {
    const profile = { gameId: 'g', camera: 'quarter', tileSize: 32 } as unknown as StageDefaults
    const text = shown(h(TileFields, { root: '/r', kind: 'wall', form: EMPTY_TILE, profile, profiles: [profile], outputs: [], onChange: () => {}, onRedoMaterial: () => {} }))
    expect(text).toMatch(/시점 쿼터뷰 · 게임 제작 시점 따름/)
  })
})

describe('W99 g3 B04 재질 주의는 벽에서 사라지지 않고, 옮겨 간 재질은 0칸으로 잠기지 않는다', () => {
  it('벽 견본·마무리의 재질 주의 글자는 규칙 파일에서', () => {
    expect(shown(h(WallMaterialNotice, { dense: true }))).toContain(materialPattern.wallWarning)
    expect(materialPattern.wallWarning).toBe('재질 주의 · 무늬 촘촘함')
    expect(shown(h(WallMaterialNotice, { dense: false }))).not.toContain(materialPattern.wallWarning)
  })
  it('재질에서 칸을 고르지 않으면 「전체 다시 요청」이 그 컷의 모든 칸으로 열린다', () => {
    const cut = { width: 2, height: 2 }
    expect(regionRequest('material', [], cut)).toEqual({ label: '전체 다시 요청', cells: [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }, { x: 1, y: 1 }] })
    expect(regionRequest('material', [{ x: 1, y: 1 }], cut)).toEqual({ label: '선택한 1칸 다시 요청', cells: [{ x: 1, y: 1 }] })
    // Other kinds keep asking for cells.
    expect(regionRequest('wall', [], cut)).toEqual({ label: '선택한 0칸 다시 요청', cells: [] })
  })
})

describe('W99 g3 B17 타일셋의 맵 칠하기는 선택 단계', () => {
  it('칠하지 않고 다른 단계에 가면 「남음」이 아니라 「건너뜀」', () => {
    expect(mapTabStatus('tileset', false, false)).toBe('건너뜀')
    expect(mapTabStatus('tileset', false, true)).toBe('끝')
    expect(mapTabStatus('tileset', true, false)).toBe('지금')
    // A material's 바탕과 장식 is not optional: it stays 남음.
    expect(mapTabStatus('material', false, false)).toBe('남음')
  })
})
