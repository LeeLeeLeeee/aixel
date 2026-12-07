import { WEAPON_POSES, WEAPON_POSE_LABELS, type KindFinish, type KindPanelView } from '../../../shared/kinds'
import type { CellPoint } from '../../../shared/stages'

const point = (p: CellPoint | null): string => (p ? `(${p.x}, ${p.y})` : '아직 없음')

/** The finishing values in words, one row each. Empty before the first run. */
function rows(finish: KindFinish | null, view: KindPanelView): [string, string][] {
  if (view.panel === 'effect-frames') return [['프레임', '편집기의 타임라인에서 그리고 장마다 시간을 고칩니다']]
  if (!finish) return [['마무리 값', '아직 실행하지 않았습니다']]
  if (finish.kind === 'item') return [['잡는 점', finish.grip ? point(finish.grip) : '손에 들지 않는 물건']]
  if (finish.kind === 'poses') return WEAPON_POSES.map((pose) => [WEAPON_POSE_LABELS[pose], `잡는 점 ${point(finish.poses[pose].grip)} · 끝점 ${point(finish.poses[pose].tip)}`])
  if (finish.kind === 'prop') {
    const { anchor, collision, light } = finish
    return [
      ['기준점', point(anchor)],
      ['부딪히는 영역', `왼쪽 ${collision.x}, 위 ${collision.y}, ${collision.width}×${collision.height}`],
      ['빛', light ? `${point(light.at)}에서 반지름 ${light.radius}px` : '내지 않음']
    ]
  }
  return [['기준점', point(finish.anchor)], ['재생', finish.loop ? '반복' : '한 번']]
}

const TITLES: Record<KindPanelView['panel'], string> = {
  item: '마무리 · 아이템', poses: '자세 넷', prop: '마무리 · 소품', 'effect-frames': '이펙트 프레임', effect: '마무리 · 이펙트'
}

/**
 * The kind panel of 05 마무리, 06 자세 and 04 프레임 (`StageView.kindPanel`): the finishing values in words and the
 * review pictures the finishing script drew. Moving points on the picture comes with the document's `finish` (1-3절).
 */
export function KindCard({ view }: { view: KindPanelView }): React.JSX.Element {
  const suggested = view.suggestedCollision
  return (
    <section className="card kind-card">
      <p className="strong">{TITLES[view.panel]}</p>
      <dl className="kind-rows">
        {rows(view.finish, view).map(([label, value]) => (
          <div key={label} className="kind-row">
            <dt className="hint">{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        {view.tileSize ? (
          <div className="kind-row">
            <dt className="hint">한 칸</dt>
            <dd>{view.tileSize}px 격자</dd>
          </div>
        ) : null}
        {suggested ? (
          <div className="kind-row">
            <dt className="hint">제안 영역</dt>
            <dd>{`왼쪽 ${suggested.x}, 위 ${suggested.y}, ${suggested.width}×${suggested.height} · 저절로 넣지 않음`}</dd>
          </div>
        ) : null}
      </dl>
      {view.review.length ? (
        <div className="kind-review">
          {view.review.map(({ label, image }) => (
            <figure key={label} className="kind-figure">
              <img src={image} alt={label} />
              <figcaption className="hint">{label}</figcaption>
            </figure>
          ))}
        </div>
      ) : null}
    </section>
  )
}
