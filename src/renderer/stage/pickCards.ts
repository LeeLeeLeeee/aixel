import type { PickOption } from '../../shared/motions'

/**
 * 2판 2-6: a library motion's card line. It is called 「내 동작」 as everywhere else, and says which character it was
 * made on and when, so two 「걷기」 of 6컷 · 0.66초 can be told apart.
 */
export function libraryCardLine(option: Pick<PickOption, 'version' | 'fromTemplate' | 'confirmedAt' | 'madeFor' | 'aiDraft'>): string {
  const day = option.confirmedAt ? new Date(option.confirmedAt) : null
  const when = day && !Number.isNaN(day.getTime()) ? `${day.getMonth() + 1}월 ${day.getDate()}일` : null
  return [`${option.aiDraft ? 'AI 초안 · ' : ''}내 동작 ${option.version}판`, option.fromTemplate ? '기본 동작 값' : null, option.madeFor ? `${option.madeFor}에서 만듦` : null, when].filter(Boolean).join(' · ')
}

/**
 * The name a motion gets in 동작 고르기: its own name, numbered past the names in `taken` (the character's motions).
 * W55b: not past the library's, so a second character's walk is 「걷기」 as the game expects; the library copy of a
 * 기본 동작 gets its own number when saved (`addLibraryMotion`).
 */
export function freeName(base: string, taken: string[]): string {
  const used = new Set(taken.map((name) => name.toLowerCase()))
  let name = base.slice(0, 80)
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base.slice(0, 80 - ` ${n}`.length)} ${n}`
  return name
}

/** W55b: the name 동작 고르기 offers for a card: past this character's motions only, never the library's. */
export function pickedName(base: string, motions: readonly { name: string }[]): string {
  return freeName(base, motions.map((m) => m.name))
}

/** W65: the groups of 동작 고르기. 기본 동작 first, then the 내 동작 this body can take; the rest fold under 「다른 몸의 동작」. */
export interface PickGroups<T> {
  templates: T[]
  fits: T[]
  /** Motions this body cannot take, grouped by their reason so each reason is said once. */
  others: { reason: string; cards: T[] }[]
  otherCount: number
}

export function pickGroups<T extends { choice: { kind: 'template' | 'library' }; problem?: string }>(cards: readonly T[]): PickGroups<T> {
  const templates = cards.filter(({ choice, problem }) => choice.kind === 'template' && !problem)
  const fits = cards.filter(({ choice, problem }) => choice.kind === 'library' && !problem)
  const others = new Map<string, T[]>()
  for (const card of cards) if (card.problem) others.set(card.problem, [...others.get(card.problem) ?? [], card])
  return {
    templates, fits,
    others: [...others].map(([reason, list]) => ({ reason, cards: list })),
    otherCount: cards.filter(({ problem }) => problem).length
  }
}

/** W65: where 동작 고르기 uses AI, said above the AI fields. A 기본 동작 is built by the app; AI only reviews the poses after. */
export function pickAiLine(fromTemplate: boolean): string {
  return fromTemplate ? '짓기는 앱이 하고, AI는 지은 뒤 자세 검토에만 씁니다.' : '방향마다 AI 자세 검토 뒤 짓습니다.'
}
