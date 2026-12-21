import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ErrorCanvasArrival } from '../../src/renderer/errors/ErrorPicture'
import { ErrorNavigationContext, type ErrorNavigation } from '../../src/renderer/errors/errorNavigation'
import { describe, expect, it, vi } from 'vitest'
import type { ErrorGroup, ErrorOccurrenceSummary } from '../../src/shared/errors'
import { createErrorStore } from '../../src/core/errorStore'
import { errorListing, errorPage, errorRaw, occurrenceRows, scopedGroups } from '../../src/renderer/errors/errorView'
import { tempDir, tempLibrary } from './helpers'

const group = (count: number, unread: number): ErrorGroup => ({
  key: 'cause', operation: 'save', code: 'disk-full', label: '저장 공간이 부족합니다', count, unread,
  latestAt: '2026-12-16T01:00:00Z'
})

describe('오류 표시', () => {
  it('그 자리 열기 뒤에도 다시 검사한 좌표와 현재 원인을 함께 표시한다', () => {
    const place = { assetId: 'forest', stageId: '02-pixel' }
    const navigation: ErrorNavigation = {
      canOpen: () => true, open: () => true, clearArrival: vi.fn(),
      arrival: {
        root: 'library',
        occurrence: {
          id: 'old', groupKey: 'old', at: '', unread: true, operationLabel: '픽셀', target: place,
          code: 'face-empty', label: '빈 칸', raw: '', action: { kind: 'open-place', label: '그 자리 열기' }, location: { place }
        },
        crop: {
          png: 'data:image/png;base64,AA==', bounds: { x: 0, y: 0, w: 3, h: 3 }, cells: [{ x: 1, y: 0 }],
          cellCount: 1, recheckedLabel: '견본이 참조 틀과 어긋났습니다'
        }
      }
    }
    const html = renderToStaticMarkup(createElement(ErrorNavigationContext.Provider, { value: navigation },
      createElement(ErrorCanvasArrival, { root: 'library', ...place })))
    expect(html).toContain('다시 검사한 자리')
    expect(html).toContain('현재 검사 결과 · 견본이 참조 틀과 어긋났습니다')
  })

  it('발생 수와 위 줄의 미확인 원인 묶음 수를 구분한다', () => {
    const combined = { unread: 1, groups: [group(6, 4)] }
    const app = { unread: 1, groups: [group(2, 1)] }
    const listing = scopedGroups(combined, app, true)
    expect(listing).toMatchObject({ unread: 1, count: 6 })
    expect(listing.groups).toMatchObject([
      { scope: 'library', count: 4, unread: 3, shared: true },
      { scope: 'app', count: 2, unread: 1 }
    ])
    expect(listing.groups[0].selection).not.toBe(listing.groups[1].selection)
    expect(scopedGroups(app, app, false).groups.map(({ scope }) => scope)).toEqual(['app'])
  })

  it('같은 원인의 앱 발생과 라이브러리 발생을 따로 보여 주고 그 구역의 최근 시각을 쓴다', async () => {
    const { root } = await tempLibrary()
    const store = createErrorStore(await tempDir())
    const common = { operation: 'save', operationLabel: '저장', code: 'disk-full', raw: '쓰기 실패' } as const
    const libraryAt = '2026-12-16T01:00:00.000Z'
    const appAt = '2026-12-16T02:00:00.000Z'
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date(libraryAt))
      await store.record(root, { ...common, id: 'library-one' })
      vi.setSystemTime(new Date(appAt))
      await store.record(null, { ...common, id: 'app-one' })
    } finally {
      vi.useRealTimers()
    }
    const api = { ...store, onChanged: () => () => {}, retry: async () => ({ ok: true } as const) }
    const listing = await errorListing(api, root)
    const [app, library] = listing.groups
    expect(app).toMatchObject({ scope: 'app', latestAt: appAt, unread: 1 })
    expect(library).toMatchObject({ scope: 'library', latestAt: libraryAt, unread: 1 })
    expect((await occurrenceRows(api, root, library)).map(({ id }) => id)).toEqual(['library-one'])
    await api.acknowledge(root, ['library-one'])
    expect(await errorListing(api, root)).toMatchObject({ unread: 1, groups: [{ unread: 1 }, { unread: 0 }] })
  })

  it('현재 페이지의 새 발생만 확인한다', () => {
    const rows: ErrorOccurrenceSummary[] = Array.from({ length: 7 }, (_, i) => ({
      id: `run-${i}`, groupKey: 'cause', at: group(0, 0).latestAt,
      operationLabel: '저장', target: {}, unread: i !== 2
    }))
    expect(errorPage(rows, 0)).toMatchObject({ page: 0, pages: 2, unread: ['run-0', 'run-1', 'run-3', 'run-4'], totalUnread: 6 })
    expect(errorPage(rows, 1)).toMatchObject({ page: 1, unread: ['run-5', 'run-6'], totalUnread: 6 })
    expect(errorPage(rows.slice(0, 2), 2).page).toBe(0)
  })

  it('원문의 절대 경로와 사용자 폴더 경로를 가린다', () => {
    expect(errorRaw('ENOENT: /Users/person/input.png\nopen "C:\\Users\\My Name\\a.png"\n명령: ~/.local/bin/tool')).toBe(
      'ENOENT: [경로 가림]\nopen [경로 가림]\n명령: [경로 가림]'
    )
    expect(errorRaw('범위 4/5 · 4×4, 다시 읽기')).toBe('범위 4/5 · 4×4, 다시 읽기')
    expect(errorRaw('open /Users/My Name/input.png, 다시 읽기')).toBe('open [경로 가림], 다시 읽기')
    expect(errorRaw('입력 파일 `/Users/My Name/source.png`과 `C:\\My Name\\a.png` 확인 · `crop` 실패')).toBe(
      '입력 파일 [경로 가림]과 [경로 가림] 확인 · `crop` 실패'
    )
  })
})
