import { wordJosa } from '../../shared/korean'
import type { PickInfo, PickOption, PickStep } from '../../shared/motions'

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

/** W65: the groups of 동작 고르기. 기본 동작 first, then the 내 동작 made for this body; the rest fold under 「다른 몸의 동작」. */
export interface PickGroups<T> {
  templates: T[]
  fits: T[]
  /** Motions from other bodies, grouped by their reason if they cannot be used. */
  others: { reason: string | null; cards: T[] }[]
  otherCount: number
}

export function pickGroups<T extends { choice: { kind: 'template' | 'default' | 'library' }; otherBody: boolean; problem?: string }>(cards: readonly T[]): PickGroups<T> {
  const templates: T[] = []
  const fits: T[] = []
  const others = new Map<string | null, T[]>()
  let otherCount = 0
  for (const card of cards) {
    if (card.otherBody || card.problem) {
      const reason = card.problem ?? null
      others.set(reason, [...others.get(reason) ?? [], card])
      otherCount++
    } else {
      (card.choice.kind === 'library' ? fits : templates).push(card)
    }
  }
  return { templates, fits, others: [...others].map(([reason, list]) => ({ reason, cards: list })), otherCount }
}

export const PICK_AI_LINE = '자세 그림은 앱이 짓고, 컷은 고른 모델이 그립니다.'
export const PICK_BUILD_LINE = '방향마다 자세 그림을 짓고 이어서 컷을 그립니다. 다른 화면에서 일해도 됩니다.'

const STEP_WORDS: Record<PickStep['state'], string> = {
  built: '지음', waiting: '짓기 전', queued: '대기 중', running: '짓는 중', stopped: '멈춤'
}

export function pickStepWords(step: PickStep): string {
  if ((step.state === 'queued' || step.state === 'running') && step.text.endsWith('중')) return step.text
  if (step.state === 'stopped' && step.drawn && step.drawn.done < step.drawn.total) {
    return step.text.includes('자세 그림만 지음') || !step.drawn.done ? '자세 그림만 지음' : '일부 컷 비어 있음'
  }
  return STEP_WORDS[step.state]
}

/**
 * W70d 26: the line under 「이 캐릭터에 짓기」 after a press, read from that press's job: what it started with while it
 * goes on, 「다 지었습니다」 when every direction is built, the stop when it stopped. Only a stop is a warning.
 */
export function startedLine(started: { name: string; text: string; at: number } | null, jobs: PickInfo['jobs'], canResume: (job: PickInfo['jobs'][number]) => boolean): { text: string; warn: boolean } | null {
  if (!started) return null
  const job = jobs.find(({ name }) => name === started.name)
  const quoted = `「${started.name}」`
  if (!job || job.running) return { text: started.text, warn: false }
  // A stop from before this press (「이어서 짓기」 keeps it until the press goes on) is not this press's; a step stopped by
  // its own files (a refused review, a blocked plan) is.
  const fresh = !!job.stop && Date.parse(job.stop.at) >= started.at
  const step = job.steps?.find(({ state, retry }) => state === 'stopped' && (!retry || fresh))
  if (fresh || step) {
    const where = step ? `${quoted} 짓기가 ${step.label}에서 멈췄습니다.` : `${quoted} 짓기가 멈췄습니다.`
    // 리뷰 3: 「이어서 짓기」 is named only when that button shows; a refused review is gone on with on its direction.
    if (step?.refused) return { text: `${where} 자세 검토가 거절했습니다. 아래 「${step.label} · 멈춤」을 눌러 까닭을 보고 「그래도 짓기」나 계획을 고쳐 다시 검토받기를 골라 주세요.`, warn: true }
    if (canResume(job)) return { text: `${quoted} 짓기가 멈췄습니다. 아래 ${quoted}에서 까닭을 보고 「이어서 짓기」를 눌러 주세요.`, warn: true }
    return { text: step ? `${where} 아래 「${step.label} · ${pickStepWords(step)}」을 눌러 까닭을 보고 그 방향을 고쳐 주세요.` : `${where} 아래 ${quoted}에서 까닭을 확인해 주세요.`, warn: true }
  }
  if (job.steps?.some(({ drawn }) => drawn && drawn.done < drawn.total) && canResume(job)) {
    return { text: `${quoted}에 아직 안 그린 컷이 있습니다. 아래 ${quoted}에서 「이어서 짓기」를 눌러 주세요.`, warn: true }
  }
  if (!job.steps?.every(({ state }) => state === 'built')) return { text: started.text, warn: false }
  if (job.later.length) return { text: `${quoted}의 그린 방향을 지었습니다. 남은 방향은 아래 ${quoted}에서 이어 짓습니다.`, warn: false }
  return { text: `${quoted}${wordJosa(started.name, '을', '를')} 다 지었습니다. 아래 ${quoted}에서 방향마다 열어 볼 수 있습니다.`, warn: false }
}

/** W70d 34: while 「이 컷만 지어 보기」 builds, how long it has taken and about how long it takes (the last try, if any). */
export function tryingLine(elapsedMs: number, lastMs: number | null): string {
  const secs = (ms: number): number => Math.round(ms / 1000)
  return `컷 하나를 짓는 중입니다… ${secs(elapsedMs)}초 지남 · ${lastMs === null ? '컷 하나에 30초쯤 걸릴 수 있습니다.' : `지난번에는 ${secs(lastMs)}초 걸렸습니다.`}`
}
