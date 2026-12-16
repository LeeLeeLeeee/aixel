import type { AixelErrorsApi, ErrorGroup, ErrorOccurrenceSummary } from '../../shared/errors'

type Listing = Awaited<ReturnType<AixelErrorsApi['list']>>
export const ERROR_PAGE_SIZE = 5

export interface ScopedErrorGroup extends ErrorGroup {
  scope: 'library' | 'app'
  selection: string
  shared?: boolean
}

export interface ErrorListing {
  unread: number
  count: number
  groups: ScopedErrorGroup[]
}

export function scopedGroups(combined: Listing, app: Listing, hasLibrary: boolean): ErrorListing {
  const appByKey = new Map(app.groups.map((group) => [group.key, group]))
  const library = hasLibrary ? combined.groups.flatMap((group): ScopedErrorGroup[] => {
    const other = appByKey.get(group.key)
    const count = group.count - (other?.count ?? 0)
    if (count <= 0) return []
    return [{ ...group, count, unread: Math.max(0, group.unread - (other?.unread ?? 0)),
      scope: 'library', selection: `library:${group.key}`, shared: !!other }]
  }) : []
  return {
    unread: combined.unread,
    count: combined.groups.reduce((sum, group) => sum + group.count, 0),
    groups: [...library, ...app.groups.map((group): ScopedErrorGroup => ({
      ...group, scope: 'app', selection: `app:${group.key}`
    }))]
  }
}

export async function occurrenceRows(api: AixelErrorsApi, root: string | null, group: ScopedErrorGroup): Promise<ErrorOccurrenceSummary[]> {
  if (group.scope === 'app') return api.group(null, group.key)
  if (!group.shared) return api.group(root, group.key)
  const [rows, app] = await Promise.all([api.group(root, group.key), api.group(null, group.key)])
  const appIds = new Set(app.map(({ id }) => id))
  return rows.filter(({ id }) => !appIds.has(id))
}

export async function errorListing(api: AixelErrorsApi, root: string | null): Promise<ErrorListing> {
  const combined = await api.list(root)
  const app = root ? await api.list(null) : combined
  const listing = scopedGroups(combined, app, root !== null)
  await Promise.all(listing.groups.filter((group) => group.shared).map(async (group) => {
    const [latest] = await occurrenceRows(api, root, group)
    if (latest) group.latestAt = latest.at
  }))
  listing.groups.sort((a, b) => b.latestAt.localeCompare(a.latestAt))
  return listing
}

export function errorPage(rows: ErrorOccurrenceSummary[], requested: number) {
  const pages = Math.max(1, Math.ceil(rows.length / ERROR_PAGE_SIZE))
  const page = Math.max(0, Math.min(requested, pages - 1))
  const visible = rows.slice(page * ERROR_PAGE_SIZE, (page + 1) * ERROR_PAGE_SIZE)
  const unread = visible.filter((row) => row.unread).map(({ id }) => id)
  return { page, pages, visible, unread, totalUnread: rows.filter((row) => row.unread).length }
}

const date = new Intl.DateTimeFormat('ko-KR', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
})

export function errorTime(at: string): string {
  const time = new Date(at)
  return Number.isNaN(time.valueOf()) ? '시각 기록 없음' : date.format(time)
}

export function errorStage(id?: string, name?: string): string | undefined {
  const nameOf: Record<string, string> = { '01-design': '시안', '02-pixel': '픽셀화', '03-clean': '정리' }
  return nameOf[id ?? ''] ?? (name && /[가-힣]/.test(name) ? name : undefined)
}

export function errorInput(row: ErrorOccurrenceSummary): string | undefined {
  const { inputStageId, inputVersion } = row.target
  if (inputVersion === undefined) return undefined
  return [errorStage(inputStageId), `${inputVersion}판`].filter(Boolean).join(' ')
}

export function errorRaw(raw: string): string {
  return raw.replace(
    /"(?:(?:file:\/\/|~?\/|[A-Za-z]:[\\/]|\\\\)[^"\r\n]+)"|'(?:(?:file:\/\/|~?\/|[A-Za-z]:[\\/]|\\\\)[^'\r\n]+)'|`+(?:file:\/\/|~?\/|[A-Za-z]:[\\/]|\\\\)[^`\r\n]+`+|(^|[ \t=(\[,:])(?:file:\/\/|~?\/|[A-Za-z]:[\\/]|\\\\)[^\r\n"'`<>|,;\])]*[^\s"'`<>|,;\])]/gm,
    (_match, prefix?: string) => `${prefix ?? ''}[경로 가림]`
  )
}
