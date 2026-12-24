import { JUMP_LIMIT, jumpPx, type CutJump } from '../../../shared/sequence'

const PARTS = [['foot', '발'], ['body', '몸통'], ['head', '머리']] as const

/** 「발 3 머리 6」: a part that cannot be measured is left out. */
export function JumpWords({ jump }: { jump: CutJump | null }): React.JSX.Element {
  const read = PARTS.flatMap(([part, name]) => {
    const px = jump && jumpPx(jump[part])
    return px === null ? [] : [{ part, name, px }]
  })
  if (jump && !read.length) return <span className="sq-dim">잴 수 없음</span>
  return <>{read.map(({ part, name, px }) => <span key={part} className={px > JUMP_LIMIT ? 'sq-bad' : 'sq-ok'}>{name} {px} </span>)}</>
}
