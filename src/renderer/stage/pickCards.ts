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
