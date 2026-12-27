import { createElement as h } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Library, MadeNoticeBar } from '../../src/renderer/library/Library'
import { BatchRows } from '../../src/renderer/library/BatchRows'
import { NewAssetScreen } from '../../src/renderer/library/NewAssetScreen'
import { EMPTY_SCENE, SceneStage } from '../../src/renderer/library/direct/SceneStage'
import { StageSettingsProvider } from '../../src/renderer/common/StageSettings'
import { BACK_FORM_KEY, FRESH_BATCH, fixLeftPick, justMadeFirst, libraryPage, madeSummary, resentChange, routeTableChange, type BatchDrafts, type LibraryPage, type MadeNotice } from '../../src/renderer/library/libraryModel'
import { TopBar } from '../../src/renderer/common/TopBar'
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
  createdAt: null, exportDate: null, preview: null, previewSize: null, problem: null, kind: 'character'
})
const result: LibraryResult = { ok: true, library: { root: '/lib', name: '온보딩', libraryId: 'l1', effectSets: [], assets: [row('a', '톨'), row('b', '녹 병정')] } }

const renderLibrary = (): string => renderToStaticMarkup(h(StageSettingsProvider, null, h(Library, {
  stageViews: { views: new Map(), failed: new Set<string>(), exportStages: new Map(), read: false },
  result, onResult: () => {}, onOpen: () => {}, onMoved: () => {}, onOpenDoc: () => {}, bodies: null, onOpenBody: () => {}, onBodiesChanged: () => {},
  onOpenPalette: () => {}, onOpenCleanupPath: () => {}, list: null, setList: () => {}, taskOrder: null, setTaskOrder: () => {}, onSketch: () => {}, onMotionBoard: () => {}
})))
const from = { kind: 'character', effectMode: 'frames', method: '픽셀' } as const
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
      kindLabel: '캐릭터', from,
      outcomes: [
        { name: '종지기', state: 'made', text: '시안 요청을 실행 순서에 넣었습니다', assetId: 'n1' },
        { name: '녹슨 기사', state: 'noDesign', text: '에셋은 만들었습니다.', assetId: 'n2' },
        { name: '견습 수도사', state: 'failed', text: '폴더를 쓰지 못했습니다.' }
      ]
    }
    const after = libraryPage({ making: true, filter: 'blocked', notice: null }, { type: 'madeMany', notice })
    expect(after).toEqual({ making: false, filter: 'all', notice })
    expect(madeSummary(notice.outcomes)).toBe('1개 만듦 · 1개 만듦·시안 요청 실패 · 1줄 못 만듦')
    const rows = ['a', 'n2', 'b', 'n1'].map((id) => ({ id }))
    expect(justMadeFirst(rows, (r) => r.id, ['n1', 'n2']).map((r) => r.id)).toEqual(['n1', 'n2', 'a', 'b'])
    // 「남은 줄 고치기」 opens the table again; a run that made nothing stays on the screen.
    expect(libraryPage(after, { type: 'fixLeft' }).making).toBe(true)
    const none: MadeNotice = { kindLabel: '캐릭터', from, outcomes: [notice.outcomes[2]] }
    expect(libraryPage({ making: true, filter: 'all', notice: null }, { type: 'madeMany', notice: none }).making).toBe(true)
  })
})

describe('W66g 만든 뒤 목록의 알림 줄', () => {
  it('줄마다 결과 칩과, 시안을 못 보낸 줄에 「시안 다시 보내기」, 못 만든 줄에 「남은 줄 고치기」가 붙는다', () => {
    const notice: MadeNotice = {
      kindLabel: '캐릭터', from,
      outcomes: [
        { name: '종지기', state: 'made', text: '시안 요청을 실행 순서에 넣었습니다', assetId: 'n1' },
        { name: '녹슨 기사', state: 'noDesign', text: 'AI 계정 한도가 찼습니다.', assetId: 'n2' },
        { name: '견습 수도사', state: 'failed', text: '폴더를 쓰지 못했습니다.' }
      ]
    }
    const html = renderToStaticMarkup(h(MadeNoticeBar, { notice, resending: null, canResend: true, onResend: () => {}, onFixLeft: () => {}, onClose: () => {} }))
      .replaceAll('<!-- -->', '')
    expect(html).toContain('캐릭터 3줄 · 줄마다 시안 3장 · 동시 실행 5개')
    const lines = html.split('<li>').slice(1)
    expect(lines[0]).toContain('만듦</span><strong>종지기</strong>')
    expect(lines[0]).not.toContain('<button')
    expect(lines[1]).toContain('에셋 만듦 · 시안 요청 실패</span><strong>녹슨 기사</strong>')
    expect(lines[1]).toContain('>시안 요청만 다시</button>')
    expect(lines[2]).toContain('폴더를 쓰지 못했습니다.')
    expect(lines[2]).toContain('>남은 줄 고치기</button>')
  })
})

describe('W66g 만들기 화면의 고정 줄', () => {
  const screen = (props: { design?: DesignSelection } = {}): string => renderToStaticMarkup(h(StageSettingsProvider, null, h(NewAssetScreen, { onRedoMaterial: () => {},
    hidden: false, libraryName: '온보딩', onCancel: () => {}, root: '/lib', bodies: null, characters: [], names: [], onMade: () => {},
    onMadeMany: () => {}, onNewBodySketch: () => {}, ask: null, paletteRev: 0, initialDesign: props.design, onBusy: () => {}
  })))
  const back = (kind: string, effectMode = 'frames', effectStart = 'direct'): void =>
    sessionStorage.setItem(BACK_FORM_KEY, JSON.stringify({ kind, effectMode, effectStart, request: '', name: '' }))
  /** 아래 줄: 시작할 그림, 요청 글과 설정, 만들기 단추. */
  const bar = (html: string): string => html.slice(html.indexOf('<div class="new-ask" role="group" aria-label="만들 것">'))

  it('픽셀 캐릭터는 단계 지도 없이 그림에서 고르고, 아래 줄에 목표와 요청과 막힌 까닭을 놓는다', () => {
    back('character')
    const html = screen()
    expect(html).not.toContain('aria-label="단계 지도"')
    expect(html).toContain('role="region" aria-label="캐릭터 설정"')
    // With no profile the view is from the side, where a 사람형 starts with its limbs a little apart front and back.
    expect(html).toContain('aria-label="초기 자세 앞뒤로 조금 벌리기"')
    expect(html).toContain('aria-label="시점 옆모습"')
    expect(html).toContain('aria-label="키 48px"')
    expect(bar(html)).toContain('aria-label="이 캐릭터의 목표"')
    expect(bar(html)).toContain('id="new-request"')
    expect(bar(html)).toContain('시안 요청 · Codex')
    expect(bar(html)).toContain('AI와 모델 고르기')
    expect(bar(html)).toMatch(/<p id="new-asset-why" class="hint hint-warn">[^<]*(<a [^>]*>)?[^<]+/)
    expect(bar(html)).toMatch(/class="btn-primary new-bar-go"[^>]*disabled=""/)
    expect(bar(html)).toContain('⌘Enter')
  })

  it('종류를 바꿔도 「그만두기」는 머리 줄에, 보이는 주 단추는 아래 줄에 그대로 있다', () => {
    const screens = (['character', 'item', 'prop', 'material', 'tileset', 'wall'] as const).map((kind) => { back(kind); return screen() })
    screens.push((back('effect', 'values'), screen()), (back('effect', 'set'), screen()), (back('effect', 'layers'), screen()))
    for (const html of screens) {
      expect(html.slice(0, html.indexOf('aria-label="종류"'))).toMatch(/되돌리기<\/button>.*다시 하기<\/button>.*그만두기<\/button>/)
      const end = bar(html)
      expect(end).toMatch(/<p id="new-asset-why"[^>]*>.*<\/p><span class="run-split" id="new-ai" tabindex="-1"><button type="button" class="btn-primary new-bar-go"/)
      // 리뷰 11: the button is shown (not hidden or made invisible) for every kind.
      const go = end.slice(end.indexOf('<button type="button" class="btn-primary new-bar-go"'))
      expect(go.slice(0, go.indexOf('>'))).not.toMatch(/style=|hidden/)
    }
  })

  it('스킬 그림 묶음은 아래 줄의 주 단추 「만들고 묶음 열기」로 만들고, 다른 곳에는 따로 단추가 없다 (리뷰 7)', () => {
    back('effect', 'set')
    const html = screen()
    expect(bar(html)).toMatch(/<button type="button" class="btn-primary new-bar-go"[^>]*>만들고 묶음 열기<\/button>/)
    const above = html.slice(0, html.indexOf(bar(html)))
    expect(above).toContain('aria-label="템플릿"')
    expect(above).not.toContain('만들고 묶음 열기</button>')
    expect(above).not.toContain('이펙트 하나.')
  })

  it('AI와 계정은 만들기 단추 옆에서 고르고 3D 기준 방향은 한글 이름만 (리뷰 9, 10)', () => {
    back('character')
    const end = bar(screen())
    expect(end.indexOf('id="new-tool"')).toBeGreaterThan(end.indexOf('new-bar-go'))
    const scene = renderToStaticMarkup(h(SceneStage, { value: EMPTY_SCENE, onChange: () => {}, sel: 'base', onSel: () => {}, busy: false, game: null, file: null }))
    const bases = scene.slice(scene.indexOf('role="group" aria-label="기준 방향"'))
    expect([...bases.matchAll(/<button type="button" class="pill"[^>]*>([^<]*)</g)].map(([, name]) => name)).toEqual(['동', '남', '북', '서'])
  })

  it('종류마다 「종류 → 종류별 그림 → 그림 방식 → 만들 것」 순서다', () => {
    back('material')
    const html = screen()
    const order = ['aria-label="종류"', 'aria-label="재질 미리 보기"', 'aria-label="그림 방식"', 'aria-label="만들 것"'].map((label) => html.indexOf(label))
    expect(order.every((at) => at >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
  })

  it('시작할 그림을 고르면 「여러 개 한꺼번에」는 자리를 지킨 채 꺼지고 이유를 말한다', () => {
    const design = {
      choice: { slot: 'design', assetId: 'p', name: '톨', version: { assetId: 'p', stageId: '04-touch', version: 1, hash: 'x' } },
      set: { baseDirection: 'single', loop: false, directions: [] }
    } as unknown as DesignSelection
    const html = screen({ design })
    expect(html).toMatch(/disabled=""[^>]*aria-describedby="new-batch-why"[^>]*>여러 개 한꺼번에<\/button>/)
    expect(html).toMatch(/id="new-batch-why">시작할 그림 · 하나씩<\/p>/)
    expect(screen()).not.toContain('new-batch-why')
    expect(screen()).toContain('여러 개 한꺼번에</button>')
  })
})

describe('W66g 리뷰 반영: 누르면 어디로 가는지', () => {
  it('「남은 줄 고치기」는 알림을 만든 종류와 그림 방식의 여러 개 표를 연다 (리뷰 2)', () => {
    const notice: MadeNotice = { kindLabel: '아이템', from: { kind: 'item', effectMode: 'frames', method: '2D 그림' }, outcomes: [{ name: '열쇠', state: 'failed', text: '쓰지 못함' }] }
    expect(fixLeftPick(notice)).toEqual({ kind: 'item', effectMode: 'frames', method: '2D 그림', batch: true })
  })

  it('「시안 다시 보내기」 결과는 지금 보이는 종류가 아니라 만든 종류의 표에 적는다 (리뷰 3, 6)', () => {
    const line = { name: '녹슨 기사', request: '녹슨 기사', assetId: 'n2' }
    const batches: BatchDrafts = {
      'character': { rows: [line, { name: '종지기', request: '종지기' }], outcomes: [{ name: '녹슨 기사', state: 'noDesign', text: '못 보냄', assetId: 'n2' }] },
      'item': { rows: FRESH_BATCH, outcomes: [] }
    }
    // The item table is on screen; the character line was made earlier.
    const away = routeTableChange('item', 'character', resentChange('n2'))
    expect(away.shown).toBeNull()
    const kept = away.kept!(batches)
    expect(kept['character'].rows.map((r) => r.name)).toEqual(['종지기'])
    expect(kept['character'].outcomes[0]).toMatchObject({ state: 'made', assetId: 'n2' })
    expect(kept['item']).toBe(batches['item'])
    // The kind on screen is changed in place.
    const here = routeTableChange('character', 'character', resentChange('n2'))
    expect(here.kept).toBeNull()
    expect(here.shown!.rows!(batches['character'].rows).map((r) => r.name)).toEqual(['종지기'])
  })

  it('다른 라이브러리를 열면 앞 라이브러리의 알림이 사라진다 (리뷰 5)', () => {
    const notice: MadeNotice = { kindLabel: '캐릭터', from, outcomes: [{ name: '톨', state: 'noDesign', text: '못 보냄', assetId: 'n1' }] }
    expect(libraryPage({ making: false, filter: 'all', notice }, { type: 'otherLibrary' }).notice).toBeNull()
  })

  it('만드는 중에는 위 「라이브러리」가 자리를 지킨 채 꺼지고 이유를 말한다 (리뷰 1)', () => {
    const html = renderToStaticMarkup(h(StageSettingsProvider, null, h(TopBar, {
      root: null, crumbs: [{ label: '라이브러리', onClick: () => {}, disabledWhy: '만드는 중에는 목록으로 돌아갈 수 없습니다.' }, { label: '새 에셋 만들기' }]
    })))
    expect(html).toContain('<button type="button" class="crumb-link" disabled="" title="만드는 중에는 목록으로 돌아갈 수 없습니다.">라이브러리</button>')
  })
})

it('같은 이름 안내 자리는 경고가 없어도 있다', () => {
  const table = (duplicateWarnings: string[]) => renderToStaticMarkup(h(BatchRows, {
    rows: FRESH_BATCH, onChange: () => {}, busy: false, outcomes: [], nameOf: (name) => name, duplicateWarnings
  }))
  const warning = '1, 2번째 줄 이름이 같습니다.'
  expect(table([])).toMatch(/<p [^>]*role="status"><\/p>/)
  expect(table([warning])).toContain(`role="status">${warning}</p>`)
})
