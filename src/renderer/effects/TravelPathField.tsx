import { useEffect, useState } from 'react'
import { isCurvedTravel, type PathRef, type PathRevision } from '../../shared/effects/paths'
import { openPathEditor } from './pathNav'

/**
 * M33e 묶음 날아감 칸의 「길」 줄(설계 3-4절). M33c 묶음 화면이 날아감 칸 안에 둡니다. 길이 없으면 「곧게」, 그리면 이름과 판.
 * [길 그리기]는 경로 화면을 열고, 「저장하고 … 날아감 길로 붙이기」가 `setTravelPath`로 저장한 뒤 묶음 화면으로 돌아옵니다.
 * 이어 보기에서 몸통을 길로 날리는 계산은 `travelPointAt`, 비행 거리와 시간은 `travelFromPath`(src/shared/effects/paths.ts).
 */
export function TravelPathField({ root, setId, setName, path, onStraight }: {
  root: string
  setId: string
  setName: string
  path: PathRef | null | undefined
  /** 「곧게로」: 길을 뺍니다(`setTravelPath(root, setId, null)`). */
  onStraight: () => void
}): React.JSX.Element {
  const [read, setRead] = useState<PathRevision | null>(null)
  const [why, setWhy] = useState('')
  useEffect(() => {
    setRead(null)
    setWhy('')
    if (!path) return
    let live = true
    void window.aixelEffectPath.get(root, path).then((r) => {
      if (!live) return
      if (r.ok) setRead(r.value)
      else setWhy(`길을 읽지 못했습니다 · ${r.error}`)
    })
    return () => { live = false }
  }, [root, path?.pathId, path?.revision])
  const curved = read?.kind === 'timed' && isCurvedTravel(read.points)
  const target = { kind: 'setTravel' as const, setId, name: setName }
  return (
    <div className="travel-path" aria-label="날아감 길">
      <span className="hint" data-testid="travel-path-text">{path ? `길 · ${read ? `${read.name} · 판 ${path.revision}` : '읽는 중…'}` : '길 · 곧게'}</span>
      <span className="path-buttons">
        <button type="button" className="btn btn-sm" onClick={() => openPathEditor(path ? { open: path, target } : { use: 'projectile', target })}>
          {path ? '길 고치기' : '길 그리기'}
        </button>
        {path ? <button type="button" className="btn btn-sm" onClick={onStraight}>곧게로</button> : null}
      </span>
      <span className="hint why-slot">{why || (curved ? '게임에서는 곧게 날아감 · 길은 안내로 보냄' : '')}</span>
    </div>
  )
}
