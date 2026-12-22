import { sideMirrored } from '../../shared/characterSteps'
import { motionPictureWords, type MotionSummary } from '../../shared/motions'
import { DIRECTIONS_STAGE, DIRECTION_SETS, DIRECTION_WORDS, directionPartsStage, RIG_STAGES,
  type Direction, type DirectionPicture, type DirectionSetName } from '../../shared/rig'
import type { StageView } from '../../shared/stages'
import { mapWords } from './words'

const PARTS = RIG_STAGES[1]
const EMPTY_PICTURE = '아직 그림 없음'

function stageState(row: StageView): string {
  const version = row.versions.at(-1)?.version
  if (row.state === 'upstream-changed') return version ? `${version}판 · 앞 판 바뀜` : '앞 판 바뀜'
  if (row.activeRunId) return '실행 중'
  if (row.state === 'working' || row.state === 'review') return version ? `작업본 · 확정 ${version}판` : '작업본'
  return version ? `${version}판` : '만들기 전'
}

export function DirectionRows(p: {
  current: string
  directions: StageView
  slots: Direction[]
  set: DirectionSetName
  pictures: DirectionPicture[]
  version?: number
  parts: StageView[]
  staleConfirmedStages?: readonly string[]
  motions: MotionSummary[]
  onStage: (id: string) => void
  onMotion?: (id: string) => void
  onMotions: () => void
  motionWhy: string | null
}): React.JSX.Element {
  const base = p.directions.versions.at(-1)?.directionPictures?.find(({ kind }) => kind === 'base')?.direction ?? p.directions.directionBase
  const allowed = DIRECTION_SETS[p.set].allowed
  const directions = base ? [base, ...allowed.filter((direction) => direction !== base)] : allowed
  const stale = new Set(p.staleConfirmedStages)
  const byDirection = directions.flatMap((direction) => {
    const id = direction === base ? PARTS : directionPartsStage(direction)
    const part = p.parts.find(({ def }) => def.id === id)
    return part ? [{ direction, part }] : []
  })
  const motions = directions.flatMap((direction) => p.motions.filter((motion) => (motion.direction?.dir ?? base) === direction)
    .map((motion) => ({ direction, motion })))
  // W132: a character without 부위 is drawn whole in every direction, so none are needed.
  const partNeeded = !p.parts.some(({ def, versions }) => def.id === PARTS && versions.length) ? [] : byDirection.filter(({ direction, part }) => direction !== base && !(base && sideMirrored(base, direction, p.motions)) &&
    (!part.versions.length || part.state === 'upstream-changed' || stale.has(part.def.id)))
  return <div className="stage-direction-rows">
    <section aria-label="방향">
      <h2>방향</h2>
      {p.current !== DIRECTIONS_STAGE &&
        <button type="button" className="ws-btn" onClick={() => p.onStage(DIRECTIONS_STAGE)}>방향 그림 열기</button>}
      {p.slots.map((direction) => {
        const picture = p.pictures.find((item) => item.direction === direction)
        const name = DIRECTION_WORDS[direction]
        return <span className="stage-direction-label" key={direction}>{name} · {picture?.kind === 'base' ? picture.inputVersion ? `기준 ${picture.inputVersion}판` : '기준'
          : picture?.kind === 'flip' ? `${DIRECTION_WORDS[picture.flipFrom]} 반전`
            : picture ? p.version ? `${p.version}판` : '그림 있음' : EMPTY_PICTURE}</span>
      })}
    </section>
    <section aria-label="방향별 부위">
      <h2>방향별 부위</h2>
      {byDirection.map(({ direction, part }) => {
        const warning = part.state === 'upstream-changed' ? mapWords.choose : stale.has(part.def.id) ? mapWords.stale : null
        return <button type="button" className="ws-btn" key={part.def.id} title={warning ?? undefined}
          aria-current={part.def.id === p.current ? 'step' : undefined} onClick={() => p.onStage(part.def.id)}>
          {warning && <span className="ws-dot" role="img" aria-label={warning} />}
          {DIRECTION_WORDS[direction]}{direction === base ? ' (기준)' : ''} · {stageState(part)}
          {warning && part.state !== 'upstream-changed' && ` · ${warning}`}
        </button>
      })}
      {!byDirection.length && <span className="hint">방향별 부위 없음</span>}
    </section>
    <section aria-label="방향 동작">
      <h2>방향 동작</h2>
      {motions.map(({ direction, motion }) => <button type="button" className="ws-btn" key={motion.stageId}
        onClick={() => p.onMotion?.(motion.stageId)} disabled={!p.onMotion}>
        {motion.name} · {DIRECTION_WORDS[direction]} · {motionPictureWords(motion)}
        {(motion.upstreamChanged || motion.confirmedOnOld) && ' · 앞 판 바뀜'}
      </button>)}
      {partNeeded.map(({ direction, part }) => <button type="button" className="ws-btn" key={part.def.id}
        onClick={() => p.onStage(part.def.id)}>{DIRECTION_WORDS[direction]} · 부위 확정 필요</button>)}
      <button type="button" className="ws-btn" title={p.motionWhy ?? undefined} disabled={!!p.motionWhy}
        onClick={p.onMotions}>동작 화면 열기</button>
    </section>
  </div>
}
