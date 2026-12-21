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
 * W91 ⑤: the word each 동작 원본 menu line adds when another line reads the same (two 「내 동작 · 걷기 · 6컷」), '' when
 * none does: the first of 판, the character it was made on, the day, and the day with its time that tells every such line
 * apart, else the shortest start of each motion's id. Lines with no library motion (기본 동작) add nothing.
 */
type TwinOption = Pick<PickOption, 'id' | 'version' | 'madeFor' | 'confirmedAt'>
export function twinWords(rows: readonly { label: string; option?: TwinOption }[]): string[] {
  const words = rows.map(() => '')
  const taken = new Set(rows.map(({ label }) => label))
  const fixed = new Set(rows.filter(({ option }) => !option).map(({ label }) => label))
  const groups = new Map<string, TwinOption[]>()
  const at = new Map<TwinOption, number>()
  rows.forEach(({ label, option }, i) => {
    if (!option) return
    groups.set(label, [...groups.get(label) ?? [], option])
    at.set(option, i)
  })
  const pad = (n: number): string => String(n).padStart(2, '0')
  const day = (when?: string): Date | null => {
    const date = when ? new Date(when) : null
    return date && !Number.isNaN(date.getTime()) ? date : null
  }
  for (const [label, group] of groups) {
    if (group.length < 2 && !fixed.has(label)) continue
    const dates = group.map(({ confirmedAt }) => day(confirmedAt))
    const years = new Set(dates.map((d) => d?.getFullYear()))
    const days = dates.map((d) => d ? `${years.size > 1 ? `${d.getFullYear()}년 ` : ''}${d.getMonth() + 1}월 ${d.getDate()}일` : '')
    const full = (suffix: string): string => `${label} · ${suffix}`
    const told = [
      group.map(({ version }) => `${version}판`),
      group.map(({ madeFor }) => madeFor ?? ''),
      days,
      dates.map((d, i) => d ? `${days[i]} ${pad(d.getHours())}:${pad(d.getMinutes())}` : '')
    ].find((values) => values.every((value) => value && !taken.has(full(value))) && new Set(values).size === values.length)
    group.forEach((option, n) => {
      const { id } = option
      let suffix = told?.[n] ?? id
      if (!told) {
        for (let length = 4; length < id.length; length++) {
          const prefix = id.slice(0, length)
          if (taken.has(full(prefix)) || group.some((other) => other !== option && other.id.startsWith(prefix))) continue
          suffix = prefix
          break
        }
        for (let i = 2; taken.has(full(suffix)); i++) suffix = `${id} ${i}`
      }
      words[at.get(option)!] = suffix
      taken.add(full(suffix))
    })
  }
  return words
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

export const PICK_AI_LINE = '자세 그림 앱 · 컷 AI'
export const PICK_BUILD_LINE = '만드는 중 · 다른 화면을 열어도 됨'

const STEP_WORDS: Record<PickStep['state'], string> = {
  built: '만들기 완료', waiting: '만들기 전', queued: '대기 중', running: '만드는 중', stopped: '멈춤'
}

export function pickPhaseWords(text: string): string {
  return text.replace('짓는 중', '만드는 중').replace('짓기', '만들기').replace('짓습니다', '만듭니다')
}

export function pickStepWords(step: PickStep): string {
  if ((step.state === 'queued' || step.state === 'running') && step.text.endsWith('중')) return pickPhaseWords(step.text)
  if (step.state === 'stopped' && step.drawn && step.drawn.done < step.drawn.total) {
    return step.text.includes('자세 그림만 지음') || !step.drawn.done ? '자세 그림만 만듦' : '일부 컷 비어 있음'
  }
  return STEP_WORDS[step.state]
}

/**
 * W70d 26: the line under 「이 캐릭터에 만들기」 after a press, read from that press's job: what it started with while it
 * goes on, completion when every direction is built, and a warning for stopped or missing cuts.
 */
export function startedLine(started: { name: string; text: string; at: number } | null, jobs: PickInfo['jobs'], canResume: (job: PickInfo['jobs'][number]) => boolean): { text: string; warn: boolean } | null {
  if (!started) return null
  const job = jobs.find(({ name }) => name === started.name)
  const quoted = `「${started.name}」`
  if (!job || job.running) return { text: started.text, warn: false }
  // A stop from before this press (「이어서 만들기」 keeps it until the press goes on) is not this press's; a step stopped by
  // its own files (a refused review, a blocked plan) is.
  const fresh = !!job.stop && Date.parse(job.stop.at) >= started.at
  const step = job.steps?.find(({ state, retry }) => state === 'stopped' && (!retry || fresh))
  if (fresh || step) {
    const where = step ? ` · ${step.label}` : ''
    const reason = step?.refused ? ' · 자세 검토 거절 · 아래 방향 열기 → 그래도 만들기' : ''
    return { text: `${quoted} · 만들기 멈춤${where}${reason}`, warn: true }
  }
  if (job.steps?.some(({ drawn }) => drawn && drawn.done < drawn.total) && canResume(job)) {
    return { text: `${quoted} · 안 그린 컷 있음`, warn: true }
  }
  if (!job.steps?.every(({ state }) => state === 'built')) return { text: started.text, warn: false }
  if (job.later.length) return { text: `${quoted} · 그린 방향 완료 · 남은 방향 있음`, warn: false }
  return { text: `${quoted} · 만들기 완료`, warn: false }
}

/** W70d 34: while 「이 컷만 지어 보기」 builds, how long it has taken and about how long it takes (the last try, if any). */
export function tryingLine(elapsedMs: number, lastMs: number | null): string {
  const secs = (ms: number): number => Math.round(ms / 1000)
  return `컷 만드는 중 · ${secs(elapsedMs)}초 · ${lastMs === null ? '30초쯤 걸릴 수 있음' : `지난번 ${secs(lastMs)}초`}`
}
