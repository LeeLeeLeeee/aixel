import { DRAW_RANGES, FACE_VISIBILITY, PORTRAIT_VIEWS } from '../../shared/initialPose'
import type { LabPair, LabPixelEffect, LabPixelSettings, LabRequestEffect, LabRequestSettings } from '../../shared/optionLab'
import type { PaletteListItem } from '../../shared/palettes'
import { RUN_TOOL_LABELS, type RunTool } from '../../shared/runs'
import { gameLabel, type StageDefaults } from '../../shared/stages'
import type { StyleListItem } from '../../shared/styles'
import { DITHERING, OUTLINES } from '../library/styleLibraryModel'

/** One row of the option table: the same choices for 「지금 설정」 and 「견줄 설정」. */
export interface LabOption<T> {
  key: keyof T
  label: string
  values: { label: string; value: T[keyof T] }[]
  /** When 새 에셋 shows the option. Left out: always. */
  shown?: (settings: T) => boolean
  /** When 새 에셋 turns the option off. */
  off?: (settings: T) => boolean
  /** Typed by hand instead of picked. */
  typed?: 'number' | 'text'
  placeholder?: (settings: T) => string
}

export function option<T, K extends keyof T>(key: K, label: string, values: [label: string, value: T[K]][], shown?: (settings: T) => boolean): LabOption<T> {
  return { key, label, values: values.map(([label, value]) => ({ label, value })), shown }
}

/** The rows to show: an option 새 에셋 hides for both settings is left out. */
export function shownOptions<T>(options: LabOption<T>[], { now, compare }: LabPair<T>): LabOption<T>[] {
  return options.filter(({ shown }) => !shown || shown(now) || shown(compare))
}

export const named = <K extends string>(labels: Record<K, string>): [string, K][] => (Object.keys(labels) as K[]).map((key) => [labels[key], key])
const versionName = ({ name, version }: { name: string; version: number }): string => `${name} ${version}판`

export interface LabLibrary { profiles: StageDefaults[]; styles: StyleListItem[]; palettes: PaletteListItem[]; tools: RunTool[] }

/** Options every kind of 새 에셋 has. */
export type LabCommon = Pick<LabRequestSettings, 'gameId' | 'styleRef' | 'palette' | 'count' | 'tool'>

export function commonOptions({ profiles, styles, palettes, tools }: LabLibrary): Record<keyof LabCommon, Pick<LabOption<LabCommon>, 'key' | 'label' | 'values'>> {
  type S = LabCommon
  return {
    gameId: option<S, 'gameId'>('gameId', '게임 프로필', [...profiles.map((profile): [string, string | null] => [gameLabel(profile), profile.gameId]), ['고르지 않음', null]]),
    styleRef: option<S, 'styleRef'>('styleRef', '화풍', [['고르지 않음', null], ...styles.map((style): [string, S['styleRef']] =>
      [versionName(style), { styleId: style.styleId, version: style.version }])]),
    palette: option<S, 'palette'>('palette', '팔레트', [['프로필 색', 'profile'], ['고르지 않음', null], ...palettes.map((palette): [string, S['palette']] =>
      [versionName(palette), { paletteId: palette.paletteId, version: palette.version }])]),
    count: option<S, 'count'>('count', '시안 수', Array.from({ length: 9 }, (_, i) => [`${i + 1}장`, i + 1])),
    tool: option<S, 'tool'>('tool', 'AI', tools.map((tool) => [RUN_TOOL_LABELS[tool], tool]))
  }
}

export function requestOptions(library: LabLibrary): LabOption<LabRequestSettings>[] {
  type S = LabRequestSettings
  const fullBody = ({ range }: S): boolean => range === 'full'
  const common = commonOptions(library)
  return [
    common.gameId,
    option<S, 'camera'>('camera', '시점', [['프로필대로', 'profile'], ['옆모습', 'side'], ['탑다운', 'top-down'], ['쿼터뷰', 'quarter']]),
    option<S, 'range'>('range', '그릴 범위', named(DRAW_RANGES)),
    option<S, 'face'>('face', '얼굴', named(FACE_VISIBILITY)),
    option<S, 'view'>('view', '보는 쪽', (Object.keys(PORTRAIT_VIEWS) as S['view'][]).map((key) => [PORTRAIT_VIEWS[key].label, key]), (settings) => !fullBody(settings)),
    option<S, 'pose'>('pose', '초기 자세', [['팔 벌리기', 't'], ['팔 내리기', 'down']], (settings) => fullBody(settings) && !settings.mannequinReference),
    option<S, 'mannequinReference'>('mannequinReference', '마네킹 자세 참고', [['끔', false], ['켬', true]], fullBody),
    common.styleRef,
    common.palette,
    option<S, 'goal'>('goal', '목표', [['움직임까지', 'move'], ['서 있기만', 'stand']], fullBody),
    common.count,
    common.tool
  ]
}

export function pixelOptions(palettes: PaletteListItem[]): { group: string; options: LabOption<LabPixelSettings>[] }[] {
  type S = LabPixelSettings
  return [
    { group: '픽셀화', options: [
      option<S, 'draftMethod'>('draftMethod', '초안 방식', [['면적 평균 (A)', 'area'], ['가장 많이 쓰인 색 (D)', 'dominant']]),
      option<S, 'palette'>('palette', '팔레트', [['고르지 않음 (최대 32색)', null], ...palettes.map((palette): [string, S['palette']] =>
        [versionName(palette), { paletteId: palette.paletteId, version: palette.version }])])
    ] },
    { group: '화풍의 픽셀화 값', options: [
      option<S, 'outline'>('outline', '외곽선', [[OUTLINES.keep, { mode: 'keep' }], [OUTLINES.none, { mode: 'none' }], [`${OUTLINES['one-color']} #14121a`, { mode: 'one-color', color: '#14121a' }]]),
      option<S, 'dithering'>('dithering', '디더링', named(DITHERING) as [string, S['dithering']][]),
      option<S, 'edgeMidtones'>('edgeMidtones', '경계 중간색', [['안 씀', false], ['씀', true]])
    ] },
    { group: '편집기 · 두 색 섞기', options: [
      option<S, 'mix'>('mix', '무늬', [['섞지 않음', 'off'], ['반반', 'check'], ['점점 옅게', 'steps']]),
      option<S, 'mixWidth'>('mixWidth', '경계 양쪽 폭', [1, 2, 3, 4].map((n) => [`${n}픽셀`, n]))
    ] },
    { group: '보낼 때 덧그리기', options: [
      option<S, 'finishOutline'>('finishOutline', '외곽선', [['끔', false], ['4방향', { neighbors: 4, color: 'auto' }], ['8방향', { neighbors: 8, color: 'auto' }]]),
      option<S, 'shade'>('shade', '그늘색', [['끔', false], ['빛 왼쪽 위', { light: 'top-left' }], ['빛 오른쪽 위', { light: 'top-right' }]]),
      option<S, 'antialias'>('antialias', '안티에일리어싱', [['끔', false], ...[2, 3, 4].map((minRun): [string, S['antialias']] => [`${minRun}칸 이상 꺾임`, { minRun }])])
    ] }
  ]
}

/** Where a value goes when the design request is the same without it (W108 options.md). */
const USED_ELSEWHERE: Partial<Record<keyof LabRequestSettings, string>> = {
  palette: '픽셀화할 때 색으로 씁니다.',
  goal: '모형 단계를 넣을지 정합니다.',
  view: '그릴 범위가 상반신이나 얼굴만일 때 전달됩니다.',
  pose: '그릴 범위가 전신이고 마네킹 자세 참고를 껐을 때 전달됩니다.',
  mannequinReference: '그릴 범위가 전신일 때 전달됩니다.'
}

export function requestEffectWords({ key, sentences, images, run }: LabRequestEffect): { sent: boolean; text: string } {
  const changes = [sentences && `요청 글 ${sentences}문장 바뀜`, images && '참고 그림 바뀜', run && '실행할 AI 바뀜'].filter(Boolean)
  if (changes.length) return { sent: true, text: changes.join(' · ') }
  return { sent: false, text: ['AI에 전달되지 않음', USED_ELSEWHERE[key]].filter(Boolean).join(' · ') }
}

export function pixelEffectWords({ key, cells, sentences }: LabPixelEffect): { sent: boolean; text: string } {
  if (cells === null) return { sent: true, text: '캔버스 크기가 달라 칸 수를 견줄 수 없음' }
  if (cells) return { sent: true, text: `${cells}칸 바뀜` }
  if (sentences) return { sent: true, text: `그림 계산에는 안 쓰임 · 손질 AI 요청 글 ${sentences}문장 바뀜` }
  return { sent: false, text: key === 'mixWidth' ? '바뀐 칸 없음 · 무늬를 골랐을 때 쓰입니다.' : '바뀐 칸 없음' }
}
