import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Library, MadeNoticeBar } from '../../src/renderer/library/Library'
import { NewAssetScreen } from '../../src/renderer/library/NewAssetScreen'
import { StageSettingsProvider } from '../../src/renderer/common/StageSettings'
import { BACK_FORM_KEY, justMadeFirst, libraryPage, madeSummary, type LibraryPage, type MadeNotice } from '../../src/renderer/library/libraryModel'
import type { AssetRow, LibraryResult } from '../../src/shared/api'
import type { DesignSelection } from '../../src/renderer/library/InputFields'

/** The two storages the form reads while it renders (no browser here). */
function storage(): Storage {
  const map = new Map<string, string>()
  return {
    get length() { return map.size },
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (key) => { map.delete(key) },
    setItem: (key, value) => { map.set(key, String(value)) }
  }
}
const globals = globalThis as unknown as { sessionStorage?: Storage; localStorage?: Storage }
beforeEach(() => {
  globals.sessionStorage = storage()
  globals.localStorage = storage()
})
afterEach(() => {
  delete globals.sessionStorage
  delete globals.localStorage
})

const row = (assetId: string, name: string): AssetRow => ({
  assetId, name, kindLabel: '캐릭터', methodLabel: '픽셀', stageLabel: '디자인', migrationState: null, stateText: '', exportText: '아직 안 보냄',
  exportDate: null, preview: null, previewSize: null, problem: null, kind: 'character'
})
const result: LibraryResult = { ok: true, library: { root: '/lib', name: '온보딩', libraryId: 'l1', assets: [row('a', '톨'), row('b', '녹 병정')] } }

const renderLibrary = (): string => renderToStaticMarkup(h(StageSettingsProvider, null, h(Library, {
  result, onResult: () => {}, onOpen: () => {}, onOpenDoc: () => {}, bodies: null, onOpenBody: () => {}, onBodiesChanged: () => {},
  onOpenPalette: () => {}, onSketch: () => {}
})))
const part = (html: string, from: string, to: string): string => html.slice(html.indexOf(from), html.indexOf(to, html.indexOf(from)) + to.length)

describe('W66g 목록과 새 에셋 만들기 화면 나누기 (U6b)', () => {
  it('라이브러리 목록에는 폼이 없고, 머리의 주 단추 「새 에셋 만들기」가 만들기 화면을 연다', () => {
    const html = renderLibrary()
    const list = part(html, '<main', '</main>')
    expect(list).toContain('새 에셋 만들기</button>')
    expect(list).not.toContain('id="new-request"')
    expect(list).not.toContain('요청 글')
    // The screen is there but hidden until the button is pressed.
    expect(html).toMatch(/<div class="new-screen" hidden="">/)
    const closed: LibraryPage = { making: false, filter: 'all', notice: null }
    expect(libraryPage(closed, { type: 'new' }).making).toBe(true)
    expect(libraryPage({ ...closed, making: true }, { type: 'cancel' }).making).toBe(false)
  })

  it('다른 화면에 갔다 온 폼(시작 모양 관리, 선으로 모양 그리기)은 만들기 화면으로 돌아온다', () => {
    sessionStorage.setItem(BACK_FORM_KEY, JSON.stringify({ kind: 'effect', effectMode: 'values', effectStart: 'template', request: '', name: '' }))
    const html = renderLibrary()
    expect(html).toMatch(/<main class="page lib-main" hidden="">/)
    expect(html).toMatch(/<div class="new-screen">/)
  })

  it('여러 개를 만들면 목록으로 돌아오고, 거르기는 「모두」, 새 줄이 맨 위다', () => {
    const notice: MadeNotice = {
      kindLabel: '캐릭터',
      outcomes: [
        { name: '종지기', state: 'made', text: '시안 요청을 실행 순서에 넣었습니다', assetId: 'n1' },
        { name: '녹슨 기사', state: 'noDesign', text: '에셋은 만들었습니다.', assetId: 'n2' },
        { name: '견습 수도사', state: 'failed', text: '폴더를 쓰지 못했습니다.' }
      ]
    }
    const after = libraryPage({ making: true, filter: 'blocked', notice: null }, { type: 'madeMany', notice })
    expect(after).toEqual({ making: false, filter: 'all', notice })
    expect(madeSummary(notice.outcomes)).toBe('1개 만듦 · 1개는 시안을 못 보냄 · 1줄은 못 만듦')
    const rows = ['a', 'n2', 'b', 'n1'].map((id) => ({ id }))
    expect(justMadeFirst(rows, (r) => r.id, ['n1', 'n2']).map((r) => r.id)).toEqual(['n1', 'n2', 'a', 'b'])
    // 「남은 줄 고치기」 opens the table again; a run that made nothing stays on the screen.
    expect(libraryPage(after, { type: 'fixLeft' }).making).toBe(true)
    const none: MadeNotice = { kindLabel: '캐릭터', outcomes: [notice.outcomes[2]] }
    expect(libraryPage({ making: true, filter: 'all', notice: null }, { type: 'madeMany', notice: none }).making).toBe(true)
  })
})

describe('W66g 만든 뒤 목록의 알림 줄', () => {
  it('줄마다 결과 칩과, 시안을 못 보낸 줄에 「시안 다시 보내기」, 못 만든 줄에 「남은 줄 고치기」가 붙는다', () => {
    const notice: MadeNotice = {
      kindLabel: '캐릭터',
      outcomes: [
        { name: '종지기', state: 'made', text: '시안 요청을 실행 순서에 넣었습니다', assetId: 'n1' },
        { name: '녹슨 기사', state: 'noDesign', text: 'AI 계정 한도가 찼습니다.', assetId: 'n2' },
        { name: '견습 수도사', state: 'failed', text: '폴더를 쓰지 못했습니다.' }
      ]
    }
    const html = renderToStaticMarkup(h(MadeNoticeBar, { notice, resending: null, canResend: true, onResend: () => {}, onFixLeft: () => {}, onClose: () => {} }))
      .replaceAll('<!-- -->', '')
    expect(html).toContain('<strong>1개 만듦 · 1개는 시안을 못 보냄 · 1줄은 못 만듦</strong> 캐릭터 3줄을 보냈습니다.')
    const lines = html.split('<li>').slice(1)
    expect(lines[0]).toContain('만듦</span><strong>종지기</strong>')
    expect(lines[0]).not.toContain('<button')
    expect(lines[1]).toContain('시안 못 보냄</span><strong>녹슨 기사</strong>')
    expect(lines[1]).toContain('>시안 다시 보내기</button>')
    expect(lines[2]).toContain('이 줄은 만들기 화면 표에 남겨 두었습니다.')
    expect(lines[2]).toContain('>남은 줄 고치기</button>')
  })
})

describe('W66g 만들기 화면의 고정 줄', () => {
  const screen = (props: { design?: DesignSelection } = {}): string => renderToStaticMarkup(h(StageSettingsProvider, null, h(NewAssetScreen, {
    hidden: false, libraryName: '온보딩', onCancel: () => {}, root: '/lib', bodies: null, characters: [], names: [], onMade: () => {},
    onMadeMany: () => {}, onBodiesTab: () => {}, askSet: 0, paletteRev: 0, initialDesign: props.design
  })))
  const back = (kind: string, effectMode = 'frames', effectStart = 'direct'): void =>
    sessionStorage.setItem(BACK_FORM_KEY, JSON.stringify({ kind, effectMode, effectStart, request: '', name: '' }))
  /** The bar: what comes after the scrolling form. */
  const bar = (html: string): string => html.slice(html.indexOf('<div class="new-bar">'))

  it('종류를 바꿔도 아래 줄에 「그만두기」가 왼쪽, 주 단추가 오른쪽에 그대로 있다', () => {
    const bars = (['character', 'item', 'prop', 'material', 'tileset', 'wall'] as const).map((kind) => { back(kind); return bar(screen()) })
    bars.push((back('effect', 'values'), bar(screen())), (back('effect', 'set'), bar(screen())), (back('effect', 'layers'), bar(screen())))
    for (const html of bars) {
      expect(html).toMatch(/^<div class="new-bar"><div class="new-bar-in"><button type="button" class="btn">그만두기<\/button><p id="new-asset-why"[^>]*>.*<\/p><button type="button" class="btn-primary new-bar-go"/)
    }
  })

  it('종류마다 「종류 → 그림 방식 → 공통 설정 → 만들 것 → 종류별 설정」 순서다', () => {
    back('material')
    const html = screen()
    const order = ['aria-label="종류"', 'aria-label="그림 방식"', 'aria-label="공통 설정"', 'aria-label="만들 것"', 'aria-label="재질 설정"'].map((label) => html.indexOf(label))
    expect(order.every((at) => at >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    back('character')
    expect(screen()).toContain('aria-label="캐릭터 설정"')
  })

  it('시작할 그림을 고르면 「여러 개 한꺼번에」는 자리를 지킨 채 꺼지고 이유를 말한다', () => {
    const design = {
      choice: { slot: 'design', assetId: 'p', name: '톨', version: { assetId: 'p', stageId: '04-touch', version: 1, hash: 'x' } },
      set: { baseDirection: 'single', loop: false, directions: [] }
    } as unknown as DesignSelection
    const html = screen({ design })
    expect(html).toMatch(/disabled=""[^>]*>여러 개 한꺼번에<\/button><span id="new-batch-why" class="hint new-batch-why">시작할 그림을 고르면 하나씩만 만듭니다<\/span>/)
    expect(screen()).toMatch(/<span id="new-batch-why" class="hint new-batch-why"><\/span>/)
  })
})
