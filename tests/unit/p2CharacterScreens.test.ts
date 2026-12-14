import { describe, expect, it } from 'vitest'
import { reviewNoWords, type MotionView } from '../../src/shared/motions'
import { groupIssues, motionConfirmWhy, splitCells } from '../../src/renderer/stage/motionChecks'
import { brokenPartsCheck, plainRigText } from '../../src/core/stages/rigStages'
import type { RigPartLayer } from '../../src/core/methods/pixel/document'
import type { Rgba } from '../../src/core/png'
import { addLibraryMotion, libraryVersionInfo, readLibraryVersion } from '../../src/core/mannequinLibrary'
import { libraryCardLine } from '../../src/renderer/stage/pickCards'
import { CLEANUP_HELP, PICK_TODO_WORDS } from '../../src/renderer/stage/motionChecks'
import { modeHelp } from '../../src/renderer/mannequin/modeHelp'
import { drawBones, partOwners, tintParts } from '../../src/core/methods/pixel/rigOverlay'
import type { RigSkeleton } from '../../src/core/methods/pixel/document'
import { basisOf, defaultValues, templateById, templateMotion } from '../../src/shared/motionTemplates'
import { latestBodyPlan } from '../../src/shared/bodyPlan'
import { defaultView, type MannequinFit } from '../../src/shared/mannequin'
import { tempLibrary } from './helpers'

const BASIS_FIT: MannequinFit = { template: 'humanoid', templateVersion: latestBodyPlan('humanoid')!.version, body: {}, joints: {}, extras: [], rest: {}, view: defaultView('side', undefined), scale: 40, ground: { x: 24, y: 46 } }

// 2판 (캐릭터 단계와 동작 화면): the words the motion screen and the parts checks show.

const view = (extra: Partial<MotionView>): MotionView => ({
  version: null, canConfirm: false, canConfirmWithIssues: false, pictureIssueCount: 0, needsSourceChoice: false,
  review: { tool: 'claude', report: '', measurements: [{ top: 1, bottom: 30, areaPercent: 100 }] }, frames: [], rigFailures: [], ...extra
}) as unknown as MotionView

describe('2-4: why 「동작 확정」 is off', () => {
  it('a confirmed draft says so instead of an unexplained off button', () => {
    expect(motionConfirmWhy(view({ version: 1, confirmedSame: true }), null)).toBe('1판으로 확정했습니다. 컷을 고치면 다시 확정할 수 있습니다.')
  })
  it('names what is missing, in order', () => {
    expect(motionConfirmWhy(view({ review: null }), null)).toBe('그림 검토를 받으면 확정할 수 있습니다.')
    expect(motionConfirmWhy(view({ pictureIssueCount: 3, rigFailures: [{ text: 'a', check: 'drawn', rule: 'outline' }] }), null))
      .toBe('그림 검사 지적 3건이 있어 「지적 남긴 채 확정」으로 확정합니다.')
    expect(motionConfirmWhy(view({ rigFailures: [{ text: 'a', check: 'plan', rule: 'joint' }] }), null)).toBe('계획 검사에서 막힌 곳을 고쳐야 확정할 수 있습니다.')
    expect(motionConfirmWhy(view({ canConfirm: true }), null)).toBeNull()
    expect(motionConfirmWhy(view({ canConfirm: true }), '먼저 실행 결과를 받아들이거나 버려 주세요.')).toBe('먼저 실행 결과를 받아들이거나 버려 주세요.')
  })
})

describe('2-2: a review that said 「아니요」', () => {
  it('is read from either look of the report', () => {
    const report = '두 번 모두 짚은 곳\n없음\n\n1번째 보기 · 요청대로 보임 예 · 자연스러움 아니요\n요약\n\n2번째 보기 · 요청대로 보임 예 · 자연스러움 예\n요약'
    expect(reviewNoWords(report)).toBe('「자연스러움 아니요」')
    expect(reviewNoWords(report.replace('자연스러움 아니요', '자연스러움 예'))).toBeNull()
  })
})

describe('2-11: check words a person reads', () => {
  it('keeps both visibility counts in a folded occlusion check', () => {
    const text = '5번: 오른 앞발이 거의 다 가려져 사라짐(1/40칸 보임, 4번은 27칸).'
    expect(groupIssues([{ text, rule: 'vanish' }], [])[0].label).toBe(text.slice(4))
  })

  it('cell lists fold behind the row, and one rule is one row over its cuts', () => {
    expect(splitCells('3번: 혼자 튀어나온 칸 2칸 — 칸(x,y): (49,4), (50,4)')).toEqual({ head: '3번: 혼자 튀어나온 칸 2칸', cells: '칸(x,y): (49,4), (50,4)' })
    const frames = [{ id: 'f1' }, { id: 'f2' }, { id: 'f3' }]
    const groups = groupIssues([
      { text: '1번: 혼자 튀어나온 칸 2칸 — 칸(x,y): (1,1)', rule: 'stray', check: 'drawn', frameId: 'f1' },
      { text: '3번: 혼자 튀어나온 칸 5칸 — 칸(x,y): (2,2)', rule: 'stray', check: 'drawn', frameId: 'f3' },
      { text: '2번: 손이 몸에서 떨어짐', rule: 'joint', check: 'plan' }
    ], frames)
    expect(groups.map(({ label, cuts, items }) => [label, cuts, items.length])).toEqual([['혼자 튀어나온 칸', [1, 3], 2], ['손이 몸에서 떨어짐', [2], 1]])
  })
  it('removes whole decimal and negative amounts from the rule name but keeps the exact details', () => {
    const text = '4→5번: 바닥에 닿은 오른 다리 아래의 같은 점이 1.5칸 미끄러짐. 디딘 동안은 제자리(프레임당 -8칸)'
    const [group] = groupIssues([{ text, rule: 'slip', check: 'plan' }], [])
    expect(group.label).toBe('4→5번: 바닥에 닿은 오른 다리 아래의 같은 점이 미끄러짐. 디딘 동안은 제자리')
    expect(group.items[0].text).toBe(text)
  })
  it('the flex check names its poses in words, not fwd60, and drops the review file names', () => {
    expect(plainRigText('크게 꺾으면 떨어진 조각·작은 구멍이 늘어남(원래 자세보다): 왼팔 fwd60 조각 3개·작은 구멍 2칸, 왼다리 bend60 조각 2개·작은 구멍 0칸 — review/flex-4x.png를 봅니다'))
      .toBe('크게 꺾으면 떨어진 조각·작은 구멍이 늘어남(원래 자세보다): 왼팔 앞으로 60° 조각 3개, 작은 구멍 2칸, 왼다리 아래 마디 60° 굽힘 조각 2개, 작은 구멍 0칸')
    expect(plainRigText('크게 꺾어도 몸이 끊기거나 뚫리지 않음(review/flex-4x.png)')).toBe('크게 꺾어도 몸이 끊기거나 뚫리지 않음')
  })
})

describe('2-2: a 06 rig with no torso or a whole limb stops confirming', () => {
  const square = (w: number, h: number, filled: boolean): Rgba => ({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(filled ? 255 : 0) })
  const part = (id: string, name: string, parent: string | null, role: 'body' | 'equip' = 'body') => ({ id, name, parent, anchor: { x: 0, y: 0 }, pivot: { x: 0, y: 0 }, role })
  const layer = (shapes: Record<string, string>, places: [string, number, number, number][]): RigPartLayer => ({
    id: 'rig', name: '부위', visible: true, kind: 'rig-part',
    parts: [part('torso', '몸통', null), part('head', '머리', 'torso'), part('arm_l_up', '왼 위팔', 'torso'), part('arm_l_lo', '왼 아래팔', 'arm_l_up'), part('torch', '횃불', 'arm_l_lo', 'equip')],
    shapes: Object.entries(shapes).map(([partId, hash]) => ({ id: `s-${partId}`, partId, name: partId, image: { hash, ext: 'png' } })),
    frames: { f1: places.map(([partId, x, y, z]) => ({ partId, shapeId: `s-${partId}`, x, y, z, swap: {} })) }
  }) as RigPartLayer
  const images = new Map([['full', square(4, 4, true)], ['empty', square(4, 4, false)], ['small', square(1, 1, true)]])

  it('passes a rig whose torso shows and whose limbs have cells', () => {
    const rig = layer({ torso: 'full', head: 'small', arm_l_up: 'small', arm_l_lo: 'empty', torch: 'empty' }, [['torso', 0, 0, 0], ['head', 0, 5, 0], ['arm_l_up', 5, 0, 0], ['arm_l_lo', 6, 0, 0], ['torch', 7, 0, 0]])
    expect(brokenPartsCheck(rig, 'f1', images, 16, 16)).toMatchObject({ ok: true, level: 'block' })
  })

  it('blocks a torso covered cell for cell and a limb with no cell to its end (the held torch does not count)', () => {
    const rig = layer({ torso: 'full', head: 'full', arm_l_up: 'empty', arm_l_lo: 'empty', torch: 'full' }, [['torso', 0, 0, 0], ['head', 0, 0, 1], ['arm_l_up', 5, 0, 0], ['arm_l_lo', 6, 0, 0], ['torch', 7, 0, 0]])
    const check = brokenPartsCheck(rig, 'f1', images, 16, 16)!
    expect(check.ok).toBe(false)
    expect(check.text).toMatch(/^몸통 보이는 칸 0칸, 왼 위팔부터 끝까지 0칸: /)
  })

  it('M51: a body drawn without a tail is not stopped by its empty tail (네발 몸 틀 always has one)', () => {
    const rig = layer({ torso: 'full', head: 'small', arm_l_up: 'small', arm_l_lo: 'small', torch: 'empty', tail_1: 'empty', tail_2: 'empty' },
      [['torso', 0, 0, 0], ['head', 0, 5, 0], ['arm_l_up', 5, 0, 0], ['arm_l_lo', 6, 0, 0], ['torch', 7, 0, 0], ['tail_1', 9, 0, 0], ['tail_2', 10, 0, 0]])
    rig.parts.push(part('tail_1', '꼬리 1', 'torso') as RigPartLayer['parts'][number], part('tail_2', '꼬리 2', 'tail_1') as RigPartLayer['parts'][number])
    expect(brokenPartsCheck(rig, 'f1', images, 16, 16)).toMatchObject({ ok: true })
  })
})

describe('2-6: library motions can be told apart', () => {
  it('a card says 내 동작, the character it was made on and the day', () => {
    expect(libraryCardLine({ version: 1, fromTemplate: true, madeFor: '고블린', confirmedAt: '2026-12-11T03:00:00Z' })).toBe('내 동작 1판 · 기본 동작 값 · 고블린에서 만듦 · 12월 11일')
    expect(libraryCardLine({ version: 2, fromTemplate: false })).toBe('내 동작 2판')
  })

  it('a second confirmed 「걷기」 is saved as 「걷기 2」 and keeps its character', async () => {
    const lib = await tempLibrary()
    const template = templateById('humanoid-walk')!
    const walk = { ...templateMotion(template, defaultValues(template), basisOf(BASIS_FIT)), name: '걷기' }
    const first = await addLibraryMotion(lib, 'humanoid-walk', walk, true, '고블린')
    const second = await addLibraryMotion(lib, 'humanoid-walk', walk, true, '여우')
    expect((await readLibraryVersion(lib, 'motion', first.id, 1)).name).toBe('걷기')
    expect((await readLibraryVersion(lib, 'motion', second.id, 1)).name).toBe('걷기 2')
    expect(await libraryVersionInfo(lib, 'motion', second.id, 1)).toMatchObject({ madeFor: '여우' })
  })
})

describe('2판 2-1 관절과 부위를 그림에 겹침', () => {
  const blank = (w: number, h: number): Rgba => ({ width: w, height: h, data: new Uint8Array(w * h * 4) })
  const px = (img: Rgba, x: number, y: number): number[] => [...img.data.subarray((y * img.width + x) * 4, (y * img.width + x) * 4 + 4)]

  it('05 draws each bone as a blue line from its parent joint and the joints as white cells (W66 U20)', () => {
    const skeleton = {
      body: 'biped', groundY: 9, height: 9, ik: {}, tips: {}, rest: null,
      bones: [
        { id: 'hip', parent: null, pivot: { x: 2, y: 2 }, radius: 1, partId: 'body' },
        { id: 'knee', parent: 'hip', pivot: { x: 2, y: 6 }, radius: 1, partId: 'leg' }
      ]
    } as unknown as RigSkeleton // only the fields drawBones reads
    const out = drawBones(blank(5, 8), skeleton)
    expect(px(out, 2, 2)).toEqual([255, 255, 255, 255])
    expect(px(out, 2, 6)).toEqual([255, 255, 255, 255])
    expect(px(out, 2, 4)).toEqual([0x7c, 0xc8, 0xff, 255])
    expect(px(out, 0, 4)[3]).toBe(0)
  })

  it('06 tints the cells each part owns on top, and leaves empty cells empty', () => {
    const dot = (w: number, h: number): Rgba => ({ width: w, height: h, data: new Uint8Array(w * h * 4).fill(255) })
    const layer = {
      parts: [{ id: 'body', name: '몸통', parent: null }, { id: 'arm', name: '팔', parent: 'body' }],
      shapes: [{ id: 's1', partId: 'body', image: { hash: 'a' } }, { id: 's2', partId: 'arm', image: { hash: 'b' } }],
      frames: { f: [{ partId: 'body', shapeId: 's1', x: 0, y: 0 }, { partId: 'arm', shapeId: 's2', x: 1, y: 0 }] }
    } as unknown as RigPartLayer // only the fields partOwners reads
    const owners = partOwners(layer, 'f', new Map([['a', dot(2, 1)], ['b', dot(1, 1)]]), 3, 1)
    expect([...owners]).toEqual([0, 1, -1])
    const picture: Rgba = { width: 3, height: 1, data: new Uint8Array([200, 200, 200, 255, 200, 200, 200, 255, 0, 0, 0, 0]) }
    const out = tintParts(picture, owners, 2)
    expect(px(out, 0, 0)).not.toEqual([200, 200, 200, 255])
    expect(px(out, 0, 0)).not.toEqual(px(out, 1, 0))
    expect(px(out, 2, 0)).toEqual([0, 0, 0, 0])
  })
})

describe('2판 글: 자동 정리, 동작 고르기 할 일, 모형 조작', () => {
  it('says what each screen line means', () => {
    expect(CLEANUP_HELP).toContain('자동 정리')
    expect(PICK_TODO_WORDS).toBe('동작을 고르면 그 동작의 할 일이 여기에 나옵니다.')
    expect(modeHelp('translate', true)).toContain('관절 자리를 옮겨')
    expect(modeHelp('nudge', true)).toContain('관절 자리는 두고')
    expect(modeHelp('translate', false)).toBe('옮기기 · 몸 전체를 옮깁니다.')
  })
})
