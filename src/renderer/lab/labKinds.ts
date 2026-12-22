import type { AssetOutputChoice } from '../../shared/assetInputs'
import { ITEM_SIZES } from '../../shared/kinds'
import type { LabKindEffect, LabKindSettings } from '../../shared/optionLab'
import { EMPTY_KIND_FORM, kindSettings, type KindForm } from '../library/KindFields'
import { commonOptions, option, type LabCommon, type LabLibrary, type LabOption } from './labOptions'

export type { LabCommon }

export interface LabKindLibrary extends LabLibrary { outputs: AssetOutputChoice[] }

/** One kind's tab: its rows, and the app's own reading of the form. */
export interface KindLabSpec<T extends LabCommon> {
  words: string
  first: T
  second: Partial<T>
  options: LabOption<T>[]
  /** What else 새 에셋 changes with a value. */
  change(settings: T, key: keyof T, value: T[keyof T]): T
  make(settings: T, words: string): { sent: LabKindSettings; why: string | null; note?: string }
  /** Where a value goes when no result here changes. */
  used: Partial<Record<keyof T, string>>
}

const profileOf = ({ profiles }: LabLibrary, gameId: string | null) => profiles.find((profile) => profile.gameId === gameId) ?? null

type LabItem = LabCommon & Pick<KindForm, 'itemSize' | 'held' | 'madeFor'>

function itemLab(library: LabKindLibrary, common: LabCommon): KindLabSpec<LabItem> {
  const { gameId, styleRef, palette, count, tool } = commonOptions(library)
  const { itemSize, held, madeFor } = EMPTY_KIND_FORM
  return {
    words: '녹슨 철검', first: { ...common, itemSize, held, madeFor }, second: { held: false },
    options: [
      gameId,
      option<LabItem, 'itemSize'>('itemSize', '캔버스 크기', ITEM_SIZES.map((size) => [`${size}×${size}px`, size])),
      option<LabItem, 'held'>('held', '손에 들기', [['손에 듦', true], ['들지 않음', false]]),
      { ...option<LabItem, 'madeFor'>('madeFor', '들 캐릭터', [['고르지 않음', ''], ...library.outputs.filter(({ kind }) => kind === 'character')
        .map(({ name, assetId }): [string, string] => [name, assetId])]), off: (settings) => !settings.held },
      styleRef, palette, count, tool
    ],
    change: (settings, key, value) => ({ ...settings, [key]: value, ...(key === 'held' && !value && { madeFor: '' }) }),
    make: (settings, words) => {
      const { settings: kind, why } = kindSettings('item', { ...EMPTY_KIND_FORM, ...settings }, profileOf(library, settings.gameId))
      return { sent: sentOf(settings, words, kind), why }
    },
    used: { palette: '픽셀화할 때 색으로 씁니다.', madeFor: '마무리의 크기 비교와 자세에 씁니다.' }
  }
}

function sentOf({ gameId, styleRef, palette, count, tool }: LabCommon, request: string, settings: LabKindSettings['settings']): LabKindSettings {
  return { request, gameId, styleRef, palette, count, tool, settings, assetInputs: [], appStart: false }
}

/** The tab's form type stays inside its spec. */
export interface OpenLab { with<R>(use: <T extends LabCommon>(spec: KindLabSpec<T>) => R): R }
const lab = <T extends LabCommon>(open: (library: LabKindLibrary, common: LabCommon) => KindLabSpec<T>) =>
  (library: LabKindLibrary, common: LabCommon): OpenLab => ({ with: (use) => use(open(library, common)) })

export const LAB_KINDS = [
  { kind: 'item', label: '아이템', open: lab(itemLab) }
] as const

const sentenceWords = (count: number): string | 0 => count && `요청 글 ${count}문장 바뀜`

export function kindEffectWords(effect: LabKindEffect, used: string | undefined): { sent: boolean; text: string } {
  const { alone, sentences, images, run, start, stages, canvas, cells, pictures, later, values } = effect
  if (!alone) return { sent: true, text: '다른 옵션과 함께 바꿔야 해서 따로 견줄 수 없음' }
  const asked = [start && 'AI에 요청하는지가 바뀜', sentenceWords(sentences), images && '참고 그림 바뀜', run && '실행할 AI 바뀜'].filter(Boolean)
  const after = [
    later && `${later.stage} AI의 ${[sentenceWords(later.sentences), later.images && '참고 그림 바뀜'].filter(Boolean).join(', ')}`,
    stages && '단계 바뀜', canvas && '캔버스 바뀜', cells ? `그림 ${cells}칸 바뀜` : pictures && !canvas && '앱이 만든 그림 바뀜', values && '게임에 보내는 값 바뀜'
  ].filter(Boolean)
  if (asked.length) return { sent: true, text: [...asked, ...after].join(' · ') }
  if (after.length) return { sent: !!later, text: ['시안 AI에 전달되지 않음', ...after].join(' · ') }
  return { sent: false, text: ['AI에 전달되지 않음', used].filter(Boolean).join(' · ') }
}
