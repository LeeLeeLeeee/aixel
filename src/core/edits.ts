import type { DraftOrigin } from './stage'
import { canonicalJson } from './hash'
import { asArray, asRecord, asString, type JsonValue } from '../shared/json'

/** Who made an edit: the person at the canvas, an AI run, or a script tool (import etc.). */
export type Author = 'human' | `run:${string}` | `tool:${string}`

export const HUMAN_DEFAULT_REASON = '손으로 고침'

/**
 * A change that sets one value in the document, found by path. Methods that need to validate all changes
 * can opt into method-specific validation even for this change.
 */
export interface ValueChange {
  type: 'value'
  path: (string | number)[]
  before: JsonValue | null
  after: JsonValue | null
}

/** Any other `type` belongs to the document's drawing method (pixel: `cells`). */
export interface MethodChange {
  type: string
}

export type EditChange = ValueChange | MethodChange

/** One unit of history and undo (plan 4-4): a pencil stroke, a fill, one AI tool call. */
export interface EditBundle {
  id: string
  author: Author
  at: string
  reason: string
  beforeHash: string
  afterHash: string
  changes: EditChange[]
  /** A drawing accepted on a new source moves the input pin with the picture. */
  origin?: { before: DraftOrigin; after: DraftOrigin }
  /**
   * W70b 리뷰 1: cuts were built (지음) by this edit though a person asked for it (이 자세로 다시 짓기, 남은 컷 모두
   * 다시 짓기, 새 판 받기). The cuts it changed are then as built, as with an edit by an app or a run.
   */
  builds?: true
}

/**
 * W70b 리뷰2 4: builds a person asked for, saved before `builds` was recorded. The app wrote these reasons itself
 * (이 자세로 다시 짓기, 남은 컷 모두 다시 짓기, 새 판 받기, 꺾인 부위 모양 붙여 다시 짓기), so they are read as builds.
 */
const UNMARKED_BUILDS = [/^컷 .+ 자세를 다시 지음$/, /^모형 동작 \d+판 받기$/, /^꺾여서 다시 그릴 부위 모양 붙여 다시 짓기$/]

/** Whether an edit built cuts: by an app or a run, or asked by a person (marked `builds`, or an older unmarked one). */
export function buildsCuts(bundle: Pick<EditBundle, 'author' | 'builds' | 'reason'>): boolean {
  return bundle.author !== 'human' || bundle.builds === true || UNMARKED_BUILDS.some((re) => re.test(bundle.reason))
}

export function isAuthor(value: unknown): value is Author {
  if (value === 'human') return true
  return typeof value === 'string' && /^(run|tool):.+/.test(value)
}

export function reasonFor(author: Author, reason: string | undefined): string {
  const trimmed = reason?.trim() ?? ''
  if (trimmed) return trimmed
  if (author === 'human') return HUMAN_DEFAULT_REASON
  throw new Error(`${author}의 편집에는 이유를 적어야 합니다`)
}

export function isValueChange(change: EditChange): change is ValueChange {
  return change.type === 'value'
}

export function parseEditBundle(value: unknown): EditBundle {
  const raw = asRecord(value, '편집 묶음')
  if (!isAuthor(raw.author)) throw new Error(`편집 묶음: 누가(author)가 올바르지 않습니다: ${String(raw.author)}`)
  return {
    id: asString(raw.id, '편집 묶음 id'),
    author: raw.author,
    at: asString(raw.at, '편집 묶음 at'),
    reason: asString(raw.reason, '편집 묶음 reason'),
    beforeHash: asString(raw.beforeHash, '편집 묶음 beforeHash'),
    afterHash: asString(raw.afterHash, '편집 묶음 afterHash'),
    ...(raw.origin === undefined ? {} : { origin: raw.origin as EditBundle['origin'] }),
    ...(raw.builds === true ? { builds: true as const } : {}),
    changes: asArray(raw.changes, '편집 묶음 changes').map((c, i) => {
      const change = asRecord(c, `changes[${i}]`)
      asString(change.type, `changes[${i}].type`)
      return change as unknown as EditChange
    })
  }
}

/** Applies a value change to a copy of `doc`. Throws, changing nothing, if the current value is not `before`. */
export function applyValueChange<D>(doc: D, change: ValueChange, direction: 'forward' | 'backward'): D {
  const from = direction === 'forward' ? change.before : change.after
  const to = direction === 'forward' ? change.after : change.before
  if (change.path.length === 0) throw new Error('값 바꾸기: 경로가 비어 있습니다')
  const copy = structuredClone(doc) as unknown
  let parent: unknown = copy
  for (const key of change.path.slice(0, -1)) {
    parent = childOf(parent, key, change.path)
  }
  const last = change.path[change.path.length - 1]
  const container = asContainer(parent, change.path)
  const current = (container as Record<string | number, unknown>)[last] ?? null
  if (canonicalJson(current) !== canonicalJson(from)) {
    throw new Error(`값 바꾸기: ${change.path.join('.')}의 지금 값이 기록과 다릅니다`)
  }
  ;(container as Record<string | number, unknown>)[last] = structuredClone(to)
  return copy as D
}

function childOf(parent: unknown, key: string | number, path: (string | number)[]): unknown {
  const container = asContainer(parent, path)
  const next = (container as Record<string | number, unknown>)[key]
  if (next === undefined) throw new Error(`값 바꾸기: ${path.join('.')} 경로가 없습니다`)
  return next
}

function asContainer(value: unknown, path: (string | number)[]): object {
  if (value === null || typeof value !== 'object') throw new Error(`값 바꾸기: ${path.join('.')} 경로가 객체나 배열을 지나지 않습니다`)
  return value
}
