import { useEffect, useState } from 'react'
import { TRAIL_KIND_WORDS, type TrailSend as Send } from '../../../../shared/trail'

/** W219: whether the parts of the snake or of the body on legs go in this bundle. Older game-workbench versions refuse a bundle that has them. */
export function TrailSend({ root, assetId, trail, disabled, onChanged }: {
  root: string
  assetId: string
  trail: Send
  disabled: boolean
  onChanged: () => void
}): React.JSX.Element {
  const [error, setError] = useState<string | null>(null)
  /** Pressed, and not read back yet. */
  const [wanted, want] = useState<boolean | null>(null)
  useEffect(() => want(null), [trail.basicOnly])
  const set = async (on: boolean): Promise<void> => {
    want(on)
    const result = await window.aixelTrail.act({ root, assetId }, { kind: 'basicOnly', on })
      .catch((reason: unknown) => ({ ok: false as const, error: reason instanceof Error ? reason.message : String(reason) }))
    setError(result.ok ? null : result.error)
    if (result.ok) onChanged()
    else want(null)
  }
  const word = TRAIL_KIND_WORDS[trail.kind]
  return <section aria-label="이동 방식">
    <h3>이동 방식</h3>
    {trail.version === null ? <p className="hint">{word} · 확정 전이라 기본 동작만 보냅니다.</p> : <>
      <label><input type="checkbox" checked={wanted ?? trail.basicOnly} disabled={disabled || wanted !== null}
        onChange={(event) => void set(event.currentTarget.checked)} /> 기본 동작만 보내기</label>
      <p className="hint">{trail.basicOnly ? `${word} ${trail.version}판은 보내지 않습니다.`
        : `${word} ${trail.version}판 · ${trail.kind === 'walk' ? `다리 ${trail.count}개` : `몸통 ${trail.count}`} · 이 기능이 없는 옛 game-workbench는 이 묶음을 가져오지 못합니다.`}</p>
    </>}
    {trail.notes?.map(note => <p className="hint" key={note}>{note}</p>)}
    {error && <p role="alert">{error}</p>}
  </section>
}
