import type { EditorResult } from '../../shared/editor'

/**
 * W77 Z4: an editor failure is one short line; the original error, when the main process gives one, is folded under
 * 「자세한 오류」 so it can be read or copied for recovery.
 */
export function errorDetailOf(result: EditorResult): string | undefined {
  if (result.ok) return undefined
  return result.errorDetail?.trim() ? result.errorDetail : undefined
}

export function ErrorDetail({ detail, className }: { detail: string | undefined; className: string }): React.JSX.Element | null {
  if (!detail) return null
  return (
    <details className={className}>
      <summary>자세한 오류</summary>
      <pre>{detail}</pre>
    </details>
  )
}
