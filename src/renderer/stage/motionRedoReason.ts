import { z } from 'zod'
import { isPictureRigIssue, type AixelMotionsApi, type MotionRedoRuleFile, type MotionView } from '../../shared/motions'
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
/** `at`: when the person wrote it (ms), so a later save wins over an earlier one from any window. */
type Draft = { text: string; cutIds: Map<number, string>; at: number }
const motionRedoDrafts = new Map<string, Draft>()
/** When each removed request's words were removed (sent), for the same ordering. */
const removedAt = new Map<string, number>()

// issues-final 35: what a person wrote is also kept in the motion's stage folder (main `redoDrafts`), so it is there
// after the app starts again. This map is what the screens read; a motion's stored words are read into it once.
type RedoStore = Pick<AixelMotionsApi, 'readRedoDrafts' | 'saveRedoDraft'>
const redoStore = (): RedoStore | undefined => typeof window === 'undefined' ? undefined : window.aixelMotions
/** Keys written or cleared since the app started: the stored words do not replace them. */
const touched = new Set<string>()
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

/**
 * Sends the request's words as they are now (or their removal), each change at once: main writes the newest of those
 * waiting and drops older ones. A failure is shown and the newest words are sent again.
 */
function persist(key: string): Promise<void> {
  const store = redoStore()
  const { target, request } = keyParts(key)
  if (!store || !target) return Promise.resolve()
  clearTimeout(retries.get(key))
  retries.delete(key)
  const draft = motionRedoDrafts.get(key)
  const at = draft?.at ?? removedAt.get(key) ?? Date.now()
  return store.saveRedoDraft(target, request, draft
    ? { text: draft.text, cuts: Object.fromEntries([...draft.cutIds].map(([number, id]) => [String(number), id])) }
    : null, at).then(() => {
    if (!saveFailures.delete(key)) return
    changed()
  }, (error: unknown) => {
    saveFailures.set(key, error instanceof Error ? error.message : String(error))
    changed()
    retries.set(key, setTimeout(() => { void persist(key) }, RETRY_MS))
  })
}

/** Reads the motion's stored words once; resolves when they can be read with `readMotionRedoDraft`. */
export function loadMotionRedoDrafts(root: string, assetId: string, stageId: string | null): Promise<void> {
  const store = redoStore()
  if (!store || !stageId) return Promise.resolve()
  const scope = scopeOf(root, assetId, stageId)
  const known = loads.get(scope)
  if (known) return known
  loadFailed.delete(scope)
  const loading = store.readRedoDrafts({ root, assetId, stageId }).then((stored) => {
    for (const [request, { text, cuts }] of Object.entries(stored)) {
      const parts = JSON.parse(request) as unknown
      if (!Array.isArray(parts)) continue
      const key = JSON.stringify([root, assetId, stageId, ...parts])
      if (touched.has(key)) continue
      motionRedoDrafts.set(key, { text, cutIds: new Map(Object.entries(cuts).map(([number, id]) => [Number(number), id])), at: 0 })
    }
    loaded.add(scope)
  }, () => {
    loads.delete(scope)
    loadFailed.add(scope)
  }).finally(changed)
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
  motionRedoDrafts.set(key, { text, cutIds, at: Date.now() })
  removedAt.delete(key)
  touched.add(key)
  void persist(key)
}

export function readMotionRedoDraft(key: string, frames: FrameIds): string | undefined {
  const draft = motionRedoDrafts.get(key)
  return draft?.text.replace(/^컷 (\d+)([ \t]*:)/gm, (label: string, number: string, colon: string) => {
    const id = draft.cutIds.get(Number(number))
    const currentNumber = frames.findIndex((frame) => frame.id === id) + 1
    return currentNumber ? `컷 ${currentNumber}${colon}` : label
  })
}

/** review-runrace 7: resolves once the removal is on disk (or its failure is shown and will be tried again). */
export function clearMotionRedoDraft(key: string): Promise<void> {
  motionRedoDrafts.delete(key)
  removedAt.set(key, Date.now())
  touched.add(key)
  return persist(key)
}
