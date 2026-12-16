// W82 I1 공통 틀: 단계 탭과 묶음 단추(결정 4), 탭 상태 글자, 캐릭터 두 묶음, 단계를 바꿔도 같은 배율.
import { describe, expect, it } from 'vitest'
import { characterTaskGroups, DESIGN_TABS } from '../../src/renderer/workspace/characterTabs'
import { GROUP_BUTTON_FROM, menuStatus, stageTabs, tabStatus, WORKSPACE_SIZE, type WorkspaceTask } from '../../src/renderer/workspace/contract'
import { assetViewOf, rememberAssetView } from '../../src/renderer/workspace/place'

const task = (id: string, status = '', current = false): WorkspaceTask => ({ id, label: id, status, current })

describe('W82 단계 탭', () => {
  it('단계가 7개 미만인 종류는 묶음 단추 없이 모든 단계를 탭으로', () => {
    const tile = ['시안', '픽셀화', '정리', '손질', '조각', '보내기'].map((id, i) => task(id, i < 1 ? '끝' : '', i === 1))
    const shown = stageTabs([{ tasks: tile }, { title: '앞선 판', tasks: [task('1판', '확정')], menuOnly: true }])
    expect(shown.grouped).toBe(false)
    expect(shown.tabs.map(({ id }) => id)).toEqual(['시안', '픽셀화', '정리', '손질', '조각', '보내기'])
    expect(shown.current?.id).toBe('픽셀화')
  })

  it('7개 이상이면 묶음 단추, 탭은 지금 단계의 묶음만; 메뉴만 쓰는 묶음은 세지 않음', () => {
    const groups = characterTaskGroups({ touch: { status: '작업본', current: true } }, [{ title: '앞선 판', tasks: [task('v1')] }])
    const shown = stageTabs(groups)
    expect(shown.steps).toHaveLength(10)
    expect(GROUP_BUTTON_FROM).toBe(7)
    expect(shown.grouped).toBe(true)
    expect(shown.group?.title).toBe('그림 만들기')
    expect(shown.tabs.map(({ label }) => label)).toEqual(['시안', '남길 특징', '이미지 개선', '픽셀화', '손질'])
    expect(groups.at(-1)).toMatchObject({ title: '앞선 판', menuOnly: true })
  })

  it('경계: 단계 6개는 묶음 단추 없음, 7개부터 묶음 단추(결정 4 「7단계 이상」)', () => {
    const steps = (n: number) => Array.from({ length: n }, (_, i) => task(`s${i}`, '', i === 0))
    expect(stageTabs([{ title: '앞', tasks: steps(3) }, { title: '뒤', tasks: steps(3).map((t) => ({ ...t, id: `b${t.id}`, current: false })) }]).grouped).toBe(false)
    const seven = stageTabs([{ title: '앞', tasks: steps(4) }, { title: '뒤', tasks: steps(3).map((t) => ({ ...t, id: `b${t.id}`, current: false })) }])
    expect(seven.steps).toHaveLength(7)
    expect(seven.grouped).toBe(true)
    expect(seven.tabs.map(({ id }) => id)).toEqual(['s0', 's1', 's2', 's3'])
  })

  it('캐릭터는 어느 화면에서나 같은 두 묶음, 모르는 단계는 남음으로 남고 열리지 않음', () => {
    const groups = characterTaskGroups({ pose: { status: '지금', current: true, open: () => undefined } })
    expect(groups.map(({ title }) => title)).toEqual(['그림 만들기', '몸과 동작'])
    expect(groups[1].tasks.map(({ label }) => label)).toEqual(['덩어리', '관절·부위', '자세', '동작', '보내기'])
    const shown = stageTabs(groups)
    expect(shown.group?.title).toBe('몸과 동작')
    const motion = groups[1].tasks.find(({ id }) => id === 'motion')!
    expect(tabStatus(motion)).toBe('남음')
    expect(motion.open).toBeUndefined()
    expect(DESIGN_TABS).toEqual(['design', 'features', 'improve', 'pixelize'])
  })

  it('탭 글자는 끝 · 지금 · 남음 · 건너뜀 넷만', () => {
    expect(tabStatus(task('a', '끝 · 2판'))).toBe('끝')
    expect(tabStatus(task('a', '작업본', true))).toBe('지금')
    expect(tabStatus(task('a', '건너뜀'))).toBe('건너뜀')
    expect(tabStatus(task('a', '작업본'))).toBe('남음')
    expect(tabStatus(task('a', '앞이 바뀜'))).toBe('남음')
    // 써 보기2 3: the 묶음 메뉴 says 지금 on the current step as the tab does, keeping its detail.
    expect(menuStatus(task('a', '지금'))).toBe('남음')
    expect(menuStatus(task('a', '남음', true))).toBe('지금')
    expect(menuStatus(task('a', '작업본', true))).toBe('지금 · 작업본')
    expect(menuStatus(task('a', '끝 · 2판'))).toBe('끝 · 2판')
  })
})

describe('W82 칸 크기', () => {
  it('도구 48, 오른쪽 112 · 176 · 192, 시간표 행 46, 상태 글자 170 · 다음 행동 150', () => {
    expect(WORKSPACE_SIZE).toMatchObject({ tools: 48, palette: 112, list: 176, wide: 192, row: 46, timeline: 180, timelineHead: 40, state: 170, next: 150, control: 36 })
    expect(WORKSPACE_SIZE.timelineHead + 3 * WORKSPACE_SIZE.row).toBeLessThanOrEqual(WORKSPACE_SIZE.timeline)
  })

  it('단계를 바꿔도 같은 크기 그림이면 마지막 배율과 위치로 연다', () => {
    rememberAssetView('/lib', 'a1', 64, 64, { zoom: 7, scrollLeft: 12, scrollTop: 30, selection: { x: 1, y: 1, w: 2, h: 2 } })
    expect(assetViewOf('/lib', 'a1', 64, 64)).toEqual({ zoom: 7, scrollLeft: 12, scrollTop: 30 })
    expect(assetViewOf('/lib', 'a1', 1254, 1254)).toBeNull()
    expect(assetViewOf('/lib', 'other', 64, 64)).toBeNull()
  })
})
