import type { RegionReferenceKind } from '../../shared/stages'

export function RegionReferenceToggle({ kind, omitted, setOmitted }: {
  kind: RegionReferenceKind
  omitted: boolean
  setOmitted: (omitted: boolean) => void
}): React.JSX.Element {
  return (
    <label className="cleanup-toggle">
      <input type="checkbox" checked={!omitted} onChange={(event) => setOmitted(!event.target.checked)} />
      참고 · {kind === 'improved' ? '개선한 시안' : '확정한 시안'}
    </label>
  )
}
