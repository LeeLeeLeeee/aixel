import { createElement as h, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PoseHiddenPart } from '../../src/shared/characterTasks'
import type { RunRigSnapshot, RunTool } from '../../src/shared/runs'
import type { StageGraph, StageView } from '../../src/shared/stages'
import { StageSettingsProvider } from '../../src/renderer/common/StageSettings'
import { JointOverlay } from '../../src/renderer/stage/JointOverlay'
import { poseCompareLine } from '../../src/renderer/stage/tasks/PoseTask'
import {
  hiddenLine, HiddenCells, lookText, partAt, PartHighlight, partNameShift, pointerPick, posePointerGuides, partEditorShortcuts, PartRedrawConfirm, PosePartChips, PoseParts, posePartList, redrawPartRequest
} from '../../src/renderer/stage/tasks/PoseParts'

// W74 C3 자세 확인의 부위: 칩과 그림 강조, 고른 부위의 편집기 단축 단추, 가려진 픽셀 다시 받기(A7 계약, W75 전 이름 「이 부위만 다시 받기」), 무기 관절, 부위 검토.

const shown = (element: ReactElement): string => renderToStaticMarkup(element).replaceAll('<!-- -->', '')
const noop = (): void => {}

function stage(id: string, over: Partial<StageView> = {}): StageView {
  return {
    assetId: 'a', def: { id, label: id, inputs: [], editable: true }, state: 'idle', blocked: 0, versions: [], draft: null, upstream: [],
    design: null, checks: null, proposals: [], activeRunId: null, confirmWhy: null, redoWhy: null, ...over
  } as unknown as StageView
}
const draft = (hash: string) => ({ documentHash: hash, startedFrom: null, changedCells: 0, preview: 'data:draft' })

const rig: RunRigSnapshot = {
  width: 8, height: 8, partCount: 3, ikEnds: [], tips: {},
  bones: [{ id: 'torso', parent: null, pivot: { x: 4, y: 4 } }, { id: 'hand_r', parent: 'torso', pivot: { x: 6, y: 5 } }]
}
const parts = stage('06-parts', {
  draft: draft('p'),
  partIds: ['torso', 'hand_r', 'pelvis'],
  partGuide: [
    { id: 'torso', color: '#ff0000', spans: [{ x: 3, y: 3, width: 2 }] },
    { id: 'hand_r', color: '#00ff00', spans: [{ x: 6, y: 5, width: 1 }] },
    { id: 'pelvis', color: '#0000ff', spans: [] }
  ]
} as Partial<StageView>)
const graph = { kind: 'character', method: 'pixel', stages: [] } as unknown as StageGraph

function partsCard(over: { picked?: string | null; joints?: StageView; parts?: StageView; hiddenParts?: PoseHiddenPart[]; guideLocked?: boolean } = {}): string {
  return shown(h(StageSettingsProvider, null, h(PoseParts, {
    root: 'r', assetId: 'a', method: 'pixel', graph, stages: [], parts: over.parts ?? parts, joints: over.joints, rig,
    picked: over.picked ?? null, hiddenParts: over.hiddenParts ?? [], guideLocked: over.guideLocked, onPick: noop, onHover: noop, busy: false, setBusy: noop, setMessage: noop, reload: noop,
    onEditor: noop, onClassic: noop, onOpenBody: noop
  })))
}

let startRun: ReturnType<typeof vi.fn>
beforeEach(() => {
  startRun = vi.fn()
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: noop })
  vi.stubGlobal('window', {
    aixelStages: { setRigWeapon: vi.fn(), passRigLook: vi.fn(), checkSettings: vi.fn() },
    aixelRuns: { startRun, listRuns: vi.fn(), onRunsChanged: vi.fn() }
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('부위 칩', () => {
  it('부위 순서대로 이름, 색, 그림에 보이는지, 관절 점을 읽는다', () => {
    const list = posePartList(parts, rig)
    expect(list.map(({ id }) => id)).toEqual(['torso', 'hand_r', 'pelvis'])
    expect(list[1]).toMatchObject({ color: '#00ff00', seen: true, point: { x: 6, y: 5 } })
    expect(list[2]).toMatchObject({ seen: false, point: null })
    expect(posePartList(undefined, null)).toEqual([])
  })

  it('칩마다 색 점과 이름, 고름 상태를 붙이고 모두 가려진 부위는 칩 안에 「가려짐」으로 알린다', () => {
    const html = partsCard({ picked: 'hand_r', hiddenParts: [{ id: 'pelvis', spans: [{ x: 0, y: 0, width: 1, painted: true }] }] })
    expect(html).toContain('부위 <span class="hint">· 3개</span>')
    expect(html).toContain('고른 부위 · ')
    expect(html).toMatch(/aria-pressed="true"><span aria-hidden="true" class="part-guide-dot" style="background-color:#00ff00"><\/span>/)
    expect(html).toMatch(/aria-pressed="false"><span aria-hidden="true" class="part-guide-dot" style="background-color:#ff0000"><\/span>/)
    // W76hover (설명보다 흐름과 이름): the hidden part says so in its own chip; no lines under the chips.
    expect(html.match(/ · 가려짐/g)).toHaveLength(1)
    expect(html).toMatch(/style="background-color:#0000ff"><\/span>[^<]+<span class="pose-part-state"> · 가려짐<\/span><\/button>/)
  })

  it('가려진 픽셀을 칠한 부위와 빈 부위를 구별한다', () => {
    const html = partsCard({
      parts: stage('06-parts', { ...parts, partIds: ['head', 'arm_l_up', 'hand_l'] }),
      hiddenParts: [
        { id: 'head', spans: [{ x: 0, y: 0, width: 1, painted: true }] },
        { id: 'arm_l_up', spans: [{ x: 0, y: 0, width: 1, painted: false }] }
      ]
    })
    expect(html).toContain('머리<span class="pose-part-state"> · 가려짐</span>')
    expect(html).toContain('왼 위팔<span class="pose-part-state"> · 비어 있음</span>')
    expect(html).toContain('왼 손<span class="pose-part-state"> · 비어 있음</span>')
  })

  it('울타리를 자르기 전에는 경계와 가려진 픽셀 편집을 잠근다', () => {
    const html = partsCard({ picked: 'hand_r', guideLocked: true })
    expect(html).toMatch(/<button[^>]+disabled=""[^>]*>편집기로 · 부위 경계 고치기<\/button>/)
    expect(html).toMatch(/<button[^>]+disabled=""[^>]*>편집기로 · 가려진 픽셀 칠하기<\/button>/)
    expect(html).toMatch(/<button[^>]+disabled=""[^>]*>가려진 픽셀 다시 받기…<\/button>/)
    expect(html).toMatch(/<button[^>]+class="btn">울타리 그리기<\/button>/)
  })

  it('마우스를 올리거나 고른 부위는 그림 위에 칸과 관절 점을 밝힌다', () => {
    const mark = shown(h(PartHighlight, { guide: parts.partGuide![0], width: 8, height: 8, scale: 10 }))
    expect(mark).toContain('<svg class="pose-part-mark" width="80" height="80" aria-hidden="true"><rect x="30" y="30" width="20" height="10"></rect></svg>')
    const dots = shown(h(JointOverlay, { rig, moved: new Set<string>(), side: 'after', scale: 10, focus: 'hand_r' }))
    // The focused joint is drawn big and last, so no other dot covers it.
    expect(dots).toMatch(/class="joint-focus" cx="65" cy="55" r="7"><\/circle><\/svg>$/)
    expect(shown(h(JointOverlay, { rig, moved: new Set<string>(), side: 'after', scale: 10 }))).not.toContain('joint-focus')
  })

  it('W76hover: 그림의 칸에서 그 칸이 보이는 부위를 찾고, 빈 칸과 그림 밖, 모두 가려진 부위는 잡지 않는다', () => {
    const guide = parts.partGuide!
    expect(partAt(guide, 3, 3)).toBe('torso')
    expect(partAt(guide, 4, 3)).toBe('torso')
    expect(partAt(guide, 5, 3)).toBeNull()
    expect(partAt(guide, 6, 5)).toBe('hand_r')
    expect(partAt(guide, 0, 0)).toBeNull()
    expect(partAt(guide, -1, 3)).toBeNull()
    expect(partAt(guide, 3, 8)).toBeNull()
    expect(partAt(undefined, 3, 3)).toBeNull()
  })

  it('W76hover 리뷰: 누르면 지금 그림의 이름표 부위를 고르고, 그림이 바뀌었으면 지금 그림에서 다시 찾고, 관절 점 위에서는 고르지 않는다', () => {
    const guide = parts.partGuide!
    const cell = { x: 6, y: 5 }
    const under = { id: 'torso', picture: 'original' }
    const reloaded = { picture: 'original', guides: structuredClone(guide) }
    expect(pointerPick(under, reloaded, cell, false)).toBe('torso')
    const recut = [{ id: 'torso', color: '#ff0000', spans: [{ x: 0, y: 0, width: 1 }] }, { id: 'pelvis', color: '#0000ff', spans: [{ x: 6, y: 5, width: 1 }] }]
    const newPicture = { picture: 'recut', guides: recut }
    expect(pointerPick(under, newPicture, cell, false)).toBe('pelvis')
    expect(pointerPick(under, newPicture, { x: 3, y: 3 }, false)).toBeNull()
    expect(pointerPick(null, reloaded, cell, false)).toBe('hand_r')
    expect(pointerPick(under, reloaded, cell, true)).toBeNull()
  })

  it('W76hover 리뷰: 그림에서 잡는 부위는 칩에 있는 부위뿐이다(이펙트 부위는 잡지 않음)', () => {
    const withFx = stage('06-parts', {
      ...parts, partGuide: [...parts.partGuide!, { id: 'fx_spark', color: '#ffff00', spans: [{ x: 0, y: 0, width: 2 }] }]
    } as Partial<StageView>)
    expect(posePointerGuides(withFx).map(({ id }) => id)).toEqual(['torso', 'hand_r', 'pelvis'])
    expect(partAt(posePointerGuides(withFx), 0, 0)).toBeNull()
    expect(posePointerGuides(undefined)).toEqual([])
  })

  it('W76hover 리뷰: 이름표는 그림 오른쪽 절반에서 마우스 왼쪽, 아래쪽 절반에서 마우스 위에 붙어 그림 밖으로 잘리지 않는다', () => {
    expect(partNameShift(10, 10, 480, 480)).toBe('translate(14px, 8px)')
    expect(partNameShift(300, 10, 480, 480)).toBe('translate(calc(-100% - 10px), 8px)')
    expect(partNameShift(10, 470, 480, 480)).toBe('translate(14px, calc(-100% - 8px))')
    expect(partNameShift(470, 470, 480, 480)).toBe('translate(calc(-100% - 10px), calc(-100% - 8px))')
  })

  it('W76hover: 그림에서 마우스 아래 부위의 칩도 마우스를 올린 모양이 된다', () => {
    const html = shown(h(PosePartChips, { parts: posePartList(parts, rig), picked: null, hovered: 'hand_r', onPick: noop, onHover: noop }))
    expect(html).toMatch(/class="pill pose-part-hover" aria-pressed="false"><span aria-hidden="true" class="part-guide-dot" style="background-color:#00ff00">/)
    expect(html.match(/pose-part-hover/g)).toHaveLength(1)
  })
})

describe('고른 부위와 편집기', () => {
  it('부위를 고르기 전에도 편집 단추 다섯을 비활성 상태로 둔다', () => {
    const html = partsCard()
    expect(html).toContain('고른 부위 없음')
    expect(html).toContain('>울타리 그리기</button>')
    expect(html.match(/disabled="" title="부위 선택 필요"/g)).toHaveLength(5)
  })

  it('부위와 도구를 넘기고 가려진 픽셀 단추만 가려진 곳 보기를 켠다', () => {
    const [hand] = posePartList(parts, rig).filter(({ id }) => id === 'hand_r')
    expect(partEditorShortcuts(hand).map(({ key, stageId, start, why }) => [key, stageId, start, why])).toEqual([
      ['joint', '05-joints', { partId: 'hand_r', tool: 'joint' }, null],
      ['pivot', '06-parts', { partId: 'hand_r', tool: 'pivot' }, null],
      ['hidden', '06-parts', { partId: 'hand_r', tool: 'pencil', showHidden: true }, null],
      ['move', '06-parts', { partId: 'hand_r', tool: 'move' }, null]
    ])
    const [pelvis] = posePartList(parts, rig).filter(({ id }) => id === 'pelvis')
    expect(partEditorShortcuts(pelvis)[0].why).toBe('관절 점 없음')
  })

  it('고른 부위 카드는 관절 점 자리와 네 단축 단추, 공통 편집기 단추를 보인다', () => {
    const html = partsCard({ picked: 'hand_r' })
    expect(html).toContain('관절 점 · (6, 5)')
    for (const label of ['편집기로 · 점 옮기기', '편집기로 · 도는 점 나누기', '편집기로 · 가려진 픽셀 칠하기', '편집기로 · 부위 경계 고치기']) {
      expect(html).toContain(`>${label}</button>`)
    }
    expect(html).toContain('>편집기에서 관절·부위 고치기</button>')
    const pelvis = partsCard({ picked: 'pelvis' })
    expect(pelvis).toContain(' · 비어 있음')
    expect(pelvis).toContain('disabled="" title="관절 점 없음">편집기로 · 점 옮기기</button>')
  })

  it('편집기로 열 수 없는 단계면 단추를 끄고 까닭을 쓴다', () => {
    const locked = stage('06-parts', { ...parts, def: { id: '06-parts', label: '', inputs: [], editable: false } } as unknown as Partial<StageView>)
    const html = partsCard({ picked: 'hand_r', parts: locked })
    expect(html).toContain('편집할 부위 없음')
    expect(html).toContain('disabled="">편집기에서 관절·부위 고치기</button>')
  })
})

describe('가려진 픽셀 다시 받기', () => {
  const pick = { choice: { tool: 'codex' as const, account: null, model: null, effort: null }, tools: ['claude', 'codex'] as RunTool[], accounts: [], model: '', why: null, ready: true, setTool: noop, change: noop, both: false, offerBoth: false, fromAgy: false }

  it('단추를 눌러도 보내지 않고, 확인 창에서 부위와 AI를 본 뒤 보내기를 누른다', () => {
    const html = partsCard({ picked: 'hand_r' })
    expect(html).toContain('>가려진 픽셀 다시 받기…</button>')
    expect(html).not.toContain('이 부위만 다시 받기')
    expect(html).not.toContain('>보내기</button>')
    expect(startRun).not.toHaveBeenCalled()
    const [hand] = posePartList(parts, rig).filter(({ id }) => id === 'hand_r')
    const box = shown(h(StageSettingsProvider, null, h(PartRedrawConfirm, { part: hand, pick, why: null, busy: false, onSend: noop, onClose: noop })))
    expect(box).toContain('보낼 내용 · 「오른 손」 부위와 둘레 그림')
    expect(box).toContain('>보내기</button>')
    expect(box).toContain('결과 · 견준 뒤 받기 또는 버리기')
    expect(shown(h(StageSettingsProvider, null, h(PartRedrawConfirm, { part: hand, pick, why: '부위 작업본이 있을 때 보낼 수 있습니다.', busy: false, onSend: noop, onClose: noop }))))
      .toContain('disabled="">보내기</button>')
  })

  it('A7 계약대로 부위 단계의 redraw-part 실행 하나를 보낸다', () => {
    const choice = { tool: 'codex' as const, account: null, model: null, effort: null }
    expect(redrawPartRequest({ root: 'r', assetId: 'a', stageId: '06-parts' }, 'hand_r', choice, 'p')).toEqual({
      target: { root: 'r', assetId: 'a', stageId: '06-parts' },
      task: { kind: 'stage', rig: { job: 'redraw-part', parts: ['hand_r'] } },
      worker: { type: 'cli', choice }, seenDraftHash: 'p'
    })
  })
})

describe('무기 관절과 부위 검토', () => {
  it('관절 작업본의 무기 줄이 있으면 무기 관절 지우기를 두고, 관절 작업본이 없으면 끈다', () => {
    const weapon = { checks: [{ id: 'weapon', ok: true, level: 'notice', text: '오른 손에 붙음', label: '무기', amount: '', cells: [] }] }
    const withDraft = partsCard({ joints: stage('05-joints', { draft: draft('j'), checks: weapon } as unknown as Partial<StageView>) })
    expect(withDraft).toContain('오른 손에 붙음')
    expect(withDraft).toMatch(/<button type="button" class="btn">무기 관절 지우기<\/button>/)
    expect(withDraft).toContain('지우면 손 끝 복원 · 부위의 픽셀 배치 유지')
    const confirmed = partsCard({ joints: stage('05-joints', { checks: weapon } as unknown as Partial<StageView>) })
    expect(confirmed).toContain('disabled="" title="관절 작업본 필요">무기 관절 지우기</button>')
    expect(confirmed).toContain('관절 작업본 필요')
    expect(partsCard()).not.toContain('무기 관절')
    // W75plans-4: 부위로 짠 몸(물고기, 탈것)에 무기 줄이 없으면 카드 제목에도 무기를 쓰지 않는다. 사람형·네발은 그대로.
    expect(withDraft).toContain('<h2>관절, 무기, 부위 검토</h2>')
    expect(partsCard()).toContain('<h2>관절, 무기, 부위 검토</h2>')
    expect(partsCard({ parts: stage('06-parts', { ...parts, body: { labels: {}, limbs: true, plants: 2 } } as Partial<StageView>) })).toContain('<h2>관절, 무기, 부위 검토</h2>')
    const fishParts = partsCard({ parts: stage('06-parts', { ...parts, body: { labels: {}, limbs: false, plants: 0 } } as Partial<StageView>) })
    expect(fishParts).toContain('<h2>관절, 부위 검토</h2>')
    expect(fishParts).not.toContain('무기')
  })

  it('검토 전에는 아직 안 받음, 지적이 있으면 지적을 골라 고치거나 넘기게 한다', () => {
    expect(partsCard()).toContain('부위 검토 · 아직 안 받음')
    expect(partsCard()).toContain('부위 검토 요청')
    const reviewed = stage('06-parts', {
      ...parts,
      checks: { checks: [{ id: 'look-hand_r', ok: false, level: 'notice', text: 'hand_r · 손가락이 뭉개짐', label: '부위 검토', amount: '1', cells: [] }] }
    } as unknown as Partial<StageView>)
    const html = partsCard({ parts: reviewed })
    expect(html).toContain('부위 검토 · 지적 1개')
    // The part is named for the screen, not by its id.
    expect(html).toContain('aria-pressed="false">오른 손 · 손가락이 뭉개짐</button>')
  })
})

describe('그림 차이와 그림에 안 보이는 변경', () => {
  const counts = { moved: 0, hidden: 5, points: 2 }

  it('비교를 꺼 두어도 다른 픽셀 수를 쓰고, 가려진 픽셀과 옮긴 점을 따로 쓴다', () => {
    expect(poseCompareLine(null, '손질 그림', '부위를 합친 그림', 0, counts))
      .toBe('비교: 손질 그림 ↔ 부위를 합친 그림 · 지금 꺼짐 · 그림 차이: 다른 픽셀 0개 · 그림에 안 보이는 변경: 가려진 픽셀 5픽셀 칠함, 관절 점 2개 옮김')
    expect(poseCompareLine('wipe', '손질 그림', '부위를 합친 그림', 0, counts)).toContain('그림 차이: 다른 픽셀 0개')
    expect(poseCompareLine(null, '손질 그림', '부위를 합친 그림', null, null)).toContain('그림 차이 세는 중 · 그림에 안 보이는 변경 · 부위 준비 전')
    // No pair yet (부위 작업본만): only the edits.
    expect(poseCompareLine(null, null, '부위를 합친 그림', null, counts)).toBe('그림에 안 보이는 변경: 가려진 픽셀 5픽셀 칠함, 관절 점 2개 옮김')
  })

  it('검토 지적은 부위 ID 대신 부위 이름으로 쓴다', () => {
    expect(lookText('hand_r · 손가락이 뭉개짐')).toBe('오른 손 · 손가락이 뭉개짐')
    expect(lookText('지적 없음')).toBe('지적 없음')
  })
})

describe('가려진 픽셀 보기(리뷰 11)', () => {
  const hidden = [
    { id: 'arm', spans: [{ x: 1, y: 2, width: 3, painted: true }, { x: 4, y: 2, width: 1, painted: false }] },
    { id: 'leg', spans: [{ x: 0, y: 5, width: 2, painted: false }] }
  ]

  it('칠한 칸은 그 부위 색, 빈 칸은 따로 그린다', () => {
    const svg = shown(h(HiddenCells, { parts: hidden, colors: { arm: '#ff0000' }, width: 8, height: 8, scale: 10 }))
    expect(svg).toContain('class="pose-hidden-cells"')
    expect(svg).toContain('<rect x="10" y="20" width="30" height="10" fill="#ff0000"></rect>')
    expect(svg).toContain('<rect x="40" y="20" width="10" height="10" class="pose-hidden-empty"></rect>')
    expect(svg).toContain('<rect x="0" y="50" width="20" height="10" class="pose-hidden-empty"></rect>')
  })

  it('몇 칸이 가려졌고 그중 몇 칸을 칠했는지 글로 쓴다', () => {
    expect(hiddenLine(hidden)).toBe('가려진 픽셀 6 · 칠한 픽셀 3, 빈 픽셀 3')
    expect(hiddenLine([])).toBe('가려진 픽셀 없음')
  })
})
