import { z } from 'zod'
import { isPictureRigIssue, type AixelMotionsApi, type MotionRedoRuleFile, type MotionView, type StoredRedoEntry } from '../../shared/motions'
import type { StageTarget } from '../../shared/stages'

type RedoFindings = Pick<MotionView, 'frames' | 'rigFailures' | 'drawnBlocks' | 'review' | 'model'>

const CUT_PREFIX = /^(?:컷 (\d+)\s*[:·]?\s*|(\d+)번(?: 컷)?\s*[:·]\s*)/
const MAX_FINDING_LENGTH = 512
const nonEmpty = z.string().min(1)
// These bundled patterns use no quantified groups. Reject them before compiling to avoid nested repetition.
const rulePattern = nonEmpty.refine((pattern) => !/\)(?:[+*?]|\{\d)/.test(pattern)).transform((pattern) => new RegExp(pattern))
const rulesSchema = z.object({
  pictureLinesPerCut: z.number().int().positive(),
  betweenCutRules: z.array(nonEmpty),
  excludedReviewKinds: z.array(nonEmpty),
  emptyCutSummaryPrefix: nonEmpty,
  geometry: rulePattern,
  instructions: z.array(z.object({
    pattern: rulePattern,
    text: nonEmpty
  })).min(1),
  fallback: nonEmpty
})

type Rules = z.output<typeof rulesSchema>
type RulesResult = { rules: Rules } | { error: string }
let loadedRules: RulesResult | undefined

export function parseMotionRedoRules(file: MotionRedoRuleFile): RulesResult {
  if ('error' in file) return file
  try {
    return { rules: rulesSchema.parse(JSON.parse(file.text)) }
  } catch {
    return { error: '다시 요청 분류 규칙 파일의 형식이 올바르지 않습니다.' }
  }
}

export function getMotionRedoRules(): RulesResult {
  return loadedRules ??= parseMotionRedoRules(window.aixelMotions.redoRules)
}

function instruction(finding: string, rules: Rules): string {
  const long = finding.length > MAX_FINDING_LENGTH
  const excerpt = finding.slice(0, MAX_FINDING_LENGTH).trim().replace(/\s+/g, ' ')
  const text = long ? excerpt + '…' : excerpt.replace(/[.!?]+$/, '')
  const fill = (template: string, matches?: RegExpExecArray): string =>
    template.replace(/\$(\d+)/g, (_token, n: string) => n === '0' ? text : matches?.[Number(n)] ?? '')
  if (!long) {
    for (const { pattern, text: template } of rules.instructions) {
      const match = pattern.exec(text)
      if (match) return fill(template, match)
    }
  }
  return fill(rules.fallback)
}

export function motionRedoReason(motion: RedoFindings, frameIds: readonly string[], rules: Rules, fitWarnings: readonly string[] = []): string {
  const picked = new Set(frameIds)
  const blocks = new Map<number, Set<string>>()
  const pictures = new Map<number, Set<string>>()
  const add = (number: number, text: string, block: boolean): void => {
    if (!text.trim()) return
    const rows = block ? blocks : pictures
    const findings = rows.get(number) ?? new Set<string>()
    findings.add(instruction(text, rules))
    rows.set(number, findings)
  }
  const located = (text: string, frameId?: string): { number: number; detail: string } => {
    const prefix = CUT_PREFIX.exec(text)
    const byId = frameId ? motion.frames.findIndex(({ id }) => id === frameId) + 1 : 0
    const cut = prefix ?? text.match(/컷\s+(\d+)|\b(\d+)번 컷/)
    return { number: byId || Number(cut?.[1] ?? cut?.[2] ?? 0), detail: prefix ? text.slice(prefix[0].length) : text }
  }

  for (const text of [...(motion.drawnBlocks ?? []), ...(motion.model?.blocks ?? [])]) {
    // Each empty cut gets its own row, below.
    if (text.startsWith(rules.emptyCutSummaryPrefix)) continue
    const { number, detail } = located(text)
    add(number, detail, true)
  }
  for (const issue of motion.rigFailures ?? []) {
    if (issue.notice) continue
    const { number, detail } = located(issue.text, issue.cell?.frameId ?? issue.frameId)
    add(number, detail, true)
  }
  motion.frames.forEach(({ drawn }, index) => {
    const number = index + 1
    if (drawn?.state === 'missing' || motion.review?.measurements[index]?.top === null) add(number, '그림 없음', true)
  })
  const pictureNotices = (motion.rigFailures ?? []).filter((issue) =>
    issue.notice && (isPictureRigIssue(issue) || (issue.check === undefined && issue.rule === 'gaps')) &&
    !rules.betweenCutRules.includes(issue.rule ?? ''))
    .map((issue) => located(issue.text, issue.cell?.frameId ?? issue.frameId))
  for (const warning of fitWarnings) {
    const { number, detail } = located(warning)
    for (const text of detail.split(' · ')) pictureNotices.push({ number, detail: text })
  }
  const addPictureNotice = ({ number, detail }: (typeof pictureNotices)[number]): void => {
    if (number > 0) add(number, detail, false)
  }
  // Give concrete crop and size findings first claim on the available lines.
  const geometry = ({ detail }: (typeof pictureNotices)[number]) =>
    detail.length <= MAX_FINDING_LENGTH && rules.geometry.test(detail)
  pictureNotices.filter(geometry).forEach(addPictureNotice)
  // Older reports have prose only, without the issue kinds needed here.
  for (const { kind, frame, part, note } of motion.review?.issues ?? []) {
    if (rules.excludedReviewKinds.includes(kind)) continue
    add(frame ?? 0, `${part} · ${note}`, false)
  }
  pictureNotices.filter((notice) => !geometry(notice)).forEach(addPictureNotice)

  const lines = motion.frames.flatMap(({ id }, index) => {
    if (!picked.has(id)) return []
    const number = index + 1
    const required = blocks.get(number) ?? new Set<string>()
    const optional = [...(pictures.get(number) ?? [])].filter((line) => !required.has(line)).slice(0, rules.pictureLinesPerCut)
    return [...required, ...optional].map((line) => `컷 ${number}: ${line}`)
  })
  if (frameIds.length) {
    const required = blocks.get(0) ?? new Set<string>()
    const optional = [...(pictures.get(0) ?? [])].filter((line) => !required.has(line)).slice(0, rules.pictureLinesPerCut)
    lines.push(...[...required, ...optional].map((line) => `전체: ${line}`))
  }
  return lines.join('\n')
}

type FrameIds = readonly { id: string }[]
type Draft = { text: string; cutIds: Map<number, string> }
const motionRedoDrafts = new Map<string, Draft>()

// issues-final 35: what a person wrote is also kept in the motion's stage folder (main `redoDrafts`), so it is there
// after the app starts again. This map is what the screens read; a motion's stored words are read into it each time
// a screen opens its request (review-runrace2 6), so words another window wrote meanwhile are seen.
type RedoStore = Pick<AixelMotionsApi, 'readRedoDrafts' | 'saveRedoDraft'>
const redoStore = (): RedoStore | undefined => typeof window === 'undefined' ? undefined : window.aixelMotions
/** review-runrace2 5: this window, as main tells the windows' saves apart. */
const windowId = globalThis.crypto.randomUUID()
/** The file's revision each request's words were last read or written at here: this window's saves go over it. */
const revs = new Map<string, number>()
/** Requests with a save of this window on its way: reading the file does not replace their words. */
const saving = new Map<string, number>()
/**
 * review-runrace2 5: requests another window changed before this window's save; what it kept. The person's own words
 * stay here until they pick (`showOtherRedoDraft`, `keepMyRedoDraft`).
 */
const conflicts = new Map<string, StoredRedoEntry>()
const loads = new Map<string, Promise<void>>()
const loaded = new Set<string>()
const loadFailed = new Set<string>()
/** review-runrace 6: requests whose last save failed (shown to the person) and are written again a little later. */
const saveFailures = new Map<string, string>()
const retries = new Map<string, ReturnType<typeof setTimeout>>()
const RETRY_MS = 2000
const listeners = new Set<() => void>()
const changed = (): void => { for (const listener of listeners) listener() }

/** The stage and the request's own part of a key (cuts, area), as `motionRedoDraftKey` made it. */
function keyParts(key: string): { target: StageTarget | null; request: string } {
  const [root, assetId, stageId, ...request] = JSON.parse(key) as [string, string, string | null, ...unknown[]]
  return { target: stageId ? { root, assetId, stageId } : null, request: JSON.stringify(request) }
}

const scopeOf = (root: string, assetId: string, stageId: string): string => JSON.stringify([root, assetId, stageId])

/** Takes the kept words of `key` at revision `rev` (null: sent) in place of this window's. */
function take(key: string, { draft, rev }: StoredRedoEntry): void {
  revs.set(key, rev)
  if (draft) motionRedoDrafts.set(key, { text: draft.text, cutIds: new Map(Object.entries(draft.cuts).map(([number, id]) => [Number(number), id])) })
  else motionRedoDrafts.delete(key)
}

/**
 * Sends the request's words as they are now (or their removal), each change at once: main writes the newest of those
 * waiting and drops older ones. If another window changed them first, the person's words are kept here and the other
 * window's are offered (`motionRedoConflict`); a removal after sending takes the other window's newer words. A failure
 * is shown, the newest words are sent again a little later, and the returned promise rejects (review-runrace2 9).
 */
function persist(key: string): Promise<void> {
  const store = redoStore()
  const { target, request } = keyParts(key)
  if (!store || !target) return Promise.resolve()
  clearTimeout(retries.get(key))
  retries.delete(key)
  const draft = motionRedoDrafts.get(key)
  saving.set(key, (saving.get(key) ?? 0) + 1)
  return store.saveRedoDraft(target, request, draft
    ? { text: draft.text, cuts: Object.fromEntries([...draft.cutIds].map(([number, id]) => [String(number), id])) }
    : null, revs.get(key) ?? 0, windowId).then((answer) => {
    if ('conflict' in answer) {
      // Nothing of this window's is lost when it was removing sent words; typed words wait for the person's pick.
      if (motionRedoDrafts.has(key)) conflicts.set(key, answer.conflict)
      else take(key, answer.conflict)
    } else {
      revs.set(key, Math.max(revs.get(key) ?? 0, answer.rev))
    }
    if (saveFailures.delete(key) || 'conflict' in answer) changed()
  }, (error: unknown) => {
    saveFailures.set(key, error instanceof Error ? error.message : String(error))
    changed()
    retries.set(key, setTimeout(() => { persist(key).catch(() => undefined) }, RETRY_MS))
    throw error
  }).finally(() => {
    const left = (saving.get(key) ?? 1) - 1
    if (left) saving.set(key, left)
    else saving.delete(key)
  })
}

/**
 * Reads the motion's stored words (again, each time a screen opens its request); resolves when they can be read with
 * `readMotionRedoDraft`. Until then the screens hold the request back (`motionRedoDraftsState`).
 */
export function loadMotionRedoDrafts(root: string, assetId: string, stageId: string | null): Promise<void> {
  const store = redoStore()
  if (!store || !stageId) return Promise.resolve()
  const scope = scopeOf(root, assetId, stageId)
  const known = loads.get(scope)
  if (known) return known
  loaded.delete(scope)
  loadFailed.delete(scope)
  const loading = store.readRedoDrafts({ root, assetId, stageId }).then((stored) => {
    for (const [request, entry] of Object.entries(stored)) {
      const parts = JSON.parse(request) as unknown
      if (!Array.isArray(parts)) continue
      const key = JSON.stringify([root, assetId, stageId, ...parts])
      // This window's own change still on its way (or waiting to be tried again) is newer than what was read.
      if (saving.has(key) || saveFailures.has(key) || conflicts.has(key) || (revs.get(key) ?? -1) >= entry.rev) continue
      take(key, entry)
    }
    loaded.add(scope)
  }, () => {
    loadFailed.add(scope)
  }).finally(() => {
    loads.delete(scope)
    changed()
  })
  loads.set(scope, loading)
  changed()
  return loading
}

/**
 * review-runrace 3: whether the motion's stored words are read. Until then a request is not sent (its words could
 * replace the person's stored ones unseen); after a failure, reading again (`loadMotionRedoDrafts`) is offered.
 */
export function motionRedoDraftsState(root: string, assetId: string, stageId: string | null): 'ready' | 'loading' | 'failed' {
  if (!redoStore() || !stageId) return 'ready'
  const scope = scopeOf(root, assetId, stageId)
  return loaded.has(scope) ? 'ready' : loadFailed.has(scope) ? 'failed' : 'loading'
}

/** The first request whose words could not be saved, with why; null when every save went through. */
export function motionRedoSaveProblem(): string | null {
  return saveFailures.values().next().value ?? null
}

/** The words another window kept for this request after this window's (null: it sent them), while the person picks. */
export function motionRedoConflict(key: string): { text: string | null } | null {
  const conflict = conflicts.get(key)
  return conflict ? { text: conflict.draft?.text ?? null } : null
}

/** 「그 글 보기」: the other window's words replace the person's. */
export function showOtherRedoDraft(key: string): void {
  const conflict = conflicts.get(key)
  if (!conflict) return
  conflicts.delete(key)
  take(key, conflict)
  changed()
}

/** 「내 글로 저장」: the person's words are saved over the other window's. */
export function keepMyRedoDraft(key: string): Promise<void> {
  const conflict = conflicts.get(key)
  if (!conflict) return Promise.resolve()
  conflicts.delete(key)
  revs.set(key, conflict.rev)
  changed()
  return persist(key)
}

/** Calls `listener` when a load or a save's outcome changes (for the screens to read the state again). */
export function onMotionRedoDrafts(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export const motionRedoDraftKey = (root: string, assetId: string, stageId: string | null, frameIds: readonly string[],
  region?: { layerId: string; first: { x: number; y: number }; last: { x: number; y: number } }): string =>
  JSON.stringify([root, assetId, stageId, [...frameIds].sort(), region && [region.layerId, region.first.x, region.first.y, region.last.x, region.last.y]])

export function saveMotionRedoDraft(key: string, text: string, frames: FrameIds, frameIds: readonly string[]): void {
  const cutIds = new Map<number, string>()
  frames.forEach(({ id }, index) => { if (frameIds.includes(id)) cutIds.set(index + 1, id) })
  motionRedoDrafts.set(key, { text, cutIds })
  persist(key).catch(() => undefined)
}

export function readMotionRedoDraft(key: string, frames: FrameIds): string | undefined {
  const draft = motionRedoDrafts.get(key)
  return draft?.text.replace(/^컷 (\d+)([ \t]*:)/gm, (label: string, number: string, colon: string) => {
    const id = draft.cutIds.get(Number(number))
    const currentNumber = frames.findIndex((frame) => frame.id === id) + 1
    return currentNumber ? `컷 ${currentNumber}${colon}` : label
  })
}

/**
 * review-runrace 7: resolves once the removal is on disk. review-runrace2 9: rejects when it could not be written (it
 * is shown and tried again, and the app tries it once more before it quits).
 */
export function clearMotionRedoDraft(key: string): Promise<void> {
  motionRedoDrafts.delete(key)
  conflicts.delete(key)
  return persist(key)
}
