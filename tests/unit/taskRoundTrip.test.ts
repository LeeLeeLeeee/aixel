import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { CharacterTasksView, CharacterTaskVersion, CharacterTaskView } from '../../src/shared/characterTasks'
import type { StageView } from '../../src/shared/stages'
import { AssetTaskStrip, finishedMakesMotions, type StripPlace } from '../../src/renderer/stage/tasks/TaskStrip'

// W74 B7: 세 일, 동작, 게임에 보내기가 같은 일 줄을 쓰고, 일 카드는 그 일의 첫 확정 전 단계(일 화면)로 간다.
const shown = (element: React.ReactElement): string => renderToStaticMarkup(element).replaceAll('<!-- -->', '')
const noop = (): void => {}

function stage(id: string, label: string, over: Partial<StageView> = {}): StageView {
  return {
    assetId: 'a', def: { id, label, inputs: [] }, state: 'idle', blocked: 0, versions: [], draft: null, upstream: [],
    design: null, checks: null, proposals: [], activeRunId: null, confirmWhy: null, redoWhy: null, ...over
  } as unknown as StageView
}
const row = (n: number) => ({ version: n, documentHash: `v${n}`, preview: `data:v${n}`, inputs: [] })
const done = (n: number) => ({ representative: row(n), inputs: [], problems: [], stale: false }) as unknown as CharacterTaskVersion

function task(id: CharacterTaskView['id'], stageIds: string[], over: Partial<CharacterTaskView> = {}): CharacterTaskView {
  return {
    id, stageIds, representativeStageId: stageIds.at(-1)!, versions: [done(1)], hasDraft: false,
    lockedWhy: null, confirmWhy: null, draftHash: null, confirmHash: null, ...over
  } as CharacterTaskView
}

const confirmed = { state: 'confirmed', versions: [row(1)] } as unknown as Partial<StageView>
const view = {
  graph: { exportStage: '06-parts' },
  stages: [
    stage('01-design', '디자인', confirmed), stage('02-pixel', '픽셀', confirmed), stage('03-clean', '정리', confirmed), stage('04-touch', '손질', confirmed),
    stage('mannequin', '모형', confirmed), stage('05-joints', '관절'), stage('06-parts', '부위', confirmed)
  ],
  tasks: [
    task('design', ['01-design']),
    task('pixel', ['02-pixel', '03-clean', '04-touch']),
    task('pose', ['mannequin', '05-joints', '06-parts'])
  ]
} as unknown as CharacterTasksView

const strip = (place: StripPlace, onTask = noop as (stageId: string) => void) =>
  h(AssetTaskStrip, { view, runs: [], place, onTask, onSend: noop, onMotions: noop })

describe('B7 왕복: 일 줄', () => {
  it('게임에 보내기 화면에서는 그 카드가 「보는 중」이고 세 일은 아니다', () => {
    const html = shown(strip('send'))
    expect(html).toContain('게임에 보내기 · 보는 중')
    expect(html).not.toContain('동작 만들기 · 선택 · 보는 중')
    expect(html.match(/aria-current="page"/g)).toHaveLength(1)
  })

  it('동작 화면에서는 동작 카드가 「보는 중」이다', () => {
    const html = shown(strip('motion'))
    expect(html).toContain('동작 만들기 · 선택 · 보는 중')
    expect(html).not.toContain('게임에 보내기 · 보는 중')
  })

  it('일 화면에서는 그 일이 「보는 중」이다', () => {
    const html = shown(strip('pixel'))
    expect(html).toContain('픽셀 손질 · 보는 중')
    expect(html).not.toContain('게임에 보내기 · 보는 중')
  })

  it('일 카드는 그 일의 첫 확정 전 단계를 연다(모두 확정했으면 마지막 단계)', () => {
    const onTask = vi.fn()
    // AssetTaskStrip hands TaskStrip a task picker; call it as a click on each card would.
    const inner = AssetTaskStrip({ view, runs: [], place: 'send', onTask, onSend: noop, onMotions: noop }) as React.ReactElement<{ onTask: (t: CharacterTaskView) => void }>
    inner.props.onTask(view.tasks[2])
    inner.props.onTask(view.tasks[1])
    expect(onTask.mock.calls).toEqual([['05-joints'], ['04-touch']])
  })
})

describe('B7 리뷰 5: 마지막 일을 확정한 뒤 「동작 만들기」', () => {
  const open = { motion: { sub: '', lockedWhy: null, chip: null } }
  it('자세 확인이 있는 캐릭터는 「게임에 보내기」 옆에 「동작 만들기」가 있다', () => {
    expect(finishedMakesMotions(view, open)).toBe(true)
    expect(finishedMakesMotions(view, { motion: { ...open.motion, lockedWhy: '부위를 확정하면 열립니다' } })).toBe(false)
  })

  it('몸 틀이 없는 캐릭터(디자인, 픽셀 손질 두 일)는 「게임에 보내기」만 있다', () => {
    expect(finishedMakesMotions({ tasks: view.tasks.slice(0, 2) }, open)).toBe(false)
  })
})
