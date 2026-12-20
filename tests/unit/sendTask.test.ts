import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { sendActionKind, SendPlanTable } from '../../src/renderer/stage/tasks/SendTask'
import { STAND_MISSING, type ExportPreview, type ExportPreviewRow } from '../../src/shared/exportPreview'

const ready: ExportPreview = {
  baseStageId: '06-parts',
  baseVersion: 2,
  sideView: true,
  expectedVersions: { baseStageId: '06-parts', stages: {}, sources: {}, settingsHash: '' },
  rows: [],
  blockers: [],
  olderSourceMotions: [],
  lastExport: { exportVersion: 1, at: '2026-12-13T00:00:00Z' },
  history: [],
  historyNote: ''
}

describe('캐릭터 보내기 화면', () => {
  it('기준 그림, 방향과 동작을 표시하고, 최신이 아닌 기준과 제외 사유를 구별한다', () => {
    const rows: ExportPreviewRow[] = [
      { id: 'base', stageId: '06-parts', kind: 'base', name: 'idle', label: '기준 그림', version: 2, frameCount: 1 },
      { id: 'direction:e', stageId: '07-directions', kind: 'direction', name: 'idle-e', label: '오른쪽', direction: 'e', version: 3, frameCount: 1 },
      { id: 'motion-a', stageId: 'motion-a', kind: 'motion', name: '걷기', label: '걷기', version: 4, frameCount: 6,
        source: { stageId: '04-touch', version: 1 }, latestSource: { stageId: '04-touch', version: 2 }, olderSource: true,
        comparison: { status: 'ready', current: 'current', previous: 'previous', previousVersion: 3, changedCells: 12, movedPoints: 0 } },
      { id: 'motion-b', stageId: 'motion-b', kind: 'motion', name: '뛰기', label: '뛰기', version: null, frameCount: 0,
        exclusion: { kind: 'unconfirmed', reason: '확정한 동작 판이 없습니다.' } }
    ]
    const html = renderToStaticMarkup(createElement(SendPlanTable, {
      rows, selected: rows[2], labels: new Map([['04-touch', '04 손질']]), onSelect: () => {}
    }))
    expect(html).toContain('기준 그림')
    expect(html).toContain('오른쪽')
    expect(html).toContain('6컷')
    expect(html).toContain('최신 아님')
    expect(html).toContain('손질 1판')
    expect(html).toContain('최신 손질 2판')
    expect(html).toContain('바뀐 픽셀 12개')
    expect(html).toContain('옮긴 점 0개')
    expect(html).toContain('확정한 동작 판이 없습니다.')
    expect(html).toContain('aria-pressed="true"')
    expect(html).not.toMatch(/motion-[ab]|04 손질|06-parts|07-directions/)
  })

  it('옛 기준은 한 번 더 묻고, 막는 까닭이 있으면 보내지 않는다', () => {
    expect(sendActionKind(ready, null)).toBe('ready')
    const warns = { ...ready, olderSourceMotions: ['걷기'] }
    expect(sendActionKind(warns, null)).toBe('warn')
    expect(sendActionKind({ ...warns, blockers: ['방향을 다시 확정해 주세요.'] }, null)).toBe('blocked')
    expect(sendActionKind({ ...ready, baseVersion: null }, null)).toBe('blocked')
    expect(sendActionKind({ ...ready, blockers: [STAND_MISSING] }, null)).toBe('blocked')
  })

  it('실패 뒤 조회가 끝나고 지난 묶음이 그대로일 때 전체 재시도를 제공한다', () => {
    const failed = { kind: 'failed', previousExport: 1, error: '보관함에 쓰지 못했습니다.' } as const
    expect(sendActionKind(null, failed)).toBe('reading')
    expect(sendActionKind(ready, failed)).toBe('retry')
    expect(sendActionKind({ ...ready, olderSourceMotions: ['걷기'] }, failed)).toBe('retry')
    const published = { ...ready, lastExport: { ...ready.lastExport!, exportVersion: 2 } }
    expect(sendActionKind({ ...published, blockers: ['같은 묶음입니다.'] }, failed)).toBe('blocked')
    expect(sendActionKind(published, failed)).toBe('ready')
  })
})
