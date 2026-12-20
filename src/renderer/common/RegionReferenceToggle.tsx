import { mapWords } from '../stage/words'
import type { RegionReferenceKind } from '../../shared/stages'

export function RegionReferenceToggle({ character, kind, omitted, setOmitted }: {
  character?: boolean
  kind: RegionReferenceKind
  omitted: boolean
  setOmitted: (omitted: boolean) => void
}): React.JSX.Element {
  return (
    <label className="cleanup-toggle">
      <input type="checkbox" checked={!omitted} onChange={(event) => setOmitted(!event.target.checked)} />
      {character && kind === 'improved' ? mapWords.reference : <>참고 · {kind === 'improved' ? '개선한 시안' : '확정한 시안'}</>}
    </label>
  )
}
