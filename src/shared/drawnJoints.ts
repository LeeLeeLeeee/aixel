/** W240: the joints an AI read in a drawn cut, held against the 모형 the cut was drawn from. */
export const JOINT_LIMBS = { near_arm: '가까운 팔', far_arm: '먼 팔', near_leg: '가까운 다리', far_leg: '먼 다리' } as const
export type JointLimb = keyof typeof JOINT_LIMBS
export interface JointPoint { x: number; y: number }
type Three<T> = [T, T, T]

/** One arm (어깨, 팔꿈치, 손목) or leg (고관절, 무릎, 발목) of the 모형, in canvas cells. */
export interface LimbModel {
  limb: JointLimb
  points: Three<JointPoint>
  /** The side of the line from the first joint to the last (sign of `offLine`) the middle one bends to; 0: bent toward or away from the viewer. */
  side: 1 | -1 | 0
}
/** null: covered in the picture. */
export type LimbRead = Three<JointPoint | null>
export type JointReads = Record<JointLimb, LimbRead>
/** What the screen draws over a cut: the 모형 moved onto the first joint read (as it stands when there is none), and what was read. */
export interface JointLines { limb: JointLimb; side: LimbModel['side']; model: Three<JointPoint>; read: LimbRead }
export type JointVerdict = { limb: JointLimb; lines: JointLines } & ({ result: 'right' } | { result: 'unsure' | 'off'; why: string })

/**
 * Measured on 12 pictures of one 48-cell character read three times each by Claude (W240): right limbs were read at most
 * 1.0 cell on the wrong side, wrong ones 3.6–5.7. Right limbs turned at most 38° from the 모형.
 */
const WRONG_SIDE = 2
/** The first joint was covered and is put where the other limb's says. */
const WRONG_SIDE_GUESSED = 3
const BENT = 1
const TURNED = 60
/** Cells one 키 took in the pictures measured: a larger character is let off by more cells. */
const MEASURED_SCALE = 47.4

const minus = (a: JointPoint, b: JointPoint): JointPoint => ({ x: a.x - b.x, y: a.y - b.y })
const length = ({ x, y }: JointPoint): number => Math.hypot(x, y)

/** How many cells the middle joint is off the line from the first to the last; the sign tells the side. */
export function offLine([first, middle, last]: Three<JointPoint>): number {
  const line = minus(last, first), to = minus(middle, first)
  return (line.x * to.y - line.y * to.x) / Math.max(length(line), 0.1)
}

function turned(a: JointPoint, b: JointPoint): number {
  const deg = Math.abs(Math.atan2(a.y, a.x) - Math.atan2(b.y, b.x)) * 180 / Math.PI
  return deg > 180 ? 360 - deg : deg
}

const pairOf = (limb: JointLimb): JointLimb => (limb.startsWith('near') ? limb.replace('near', 'far') : limb.replace('far', 'near')) as JointLimb

/** `scale`: cells per 키. */
export function judgeJoints(models: readonly LimbModel[], reads: JointReads, scale: number): JointVerdict[] {
  const cells = Math.max(1, scale / MEASURED_SCALE)
  return models.map(({ limb, points, side }): JointVerdict => {
    const read = reads[limb]
    const pair = models.find((model) => model.limb === pairOf(limb))
    const other = reads[pairOf(limb)][0]
    // A far shoulder is behind the body in every side view: it is where the near one is, moved as the 모형's are apart.
    const apart = pair && minus(points[0], pair.points[0])
    const first = read[0] ?? (other && apart ? { x: other.x + apart.x, y: other.y + apart.y } : null)
    const [, middle, last] = read
    const by = first ? minus(first, points[0]) : { x: 0, y: 0 }
    const model = points.map(({ x, y }) => ({ x: x + by.x, y: y + by.y })) as Three<JointPoint>
    const lines: JointLines = { limb, side, model, read: [first, middle, last] }
    const say = (result: 'unsure' | 'off', why: string): JointVerdict => ({ limb, lines, result, why })
    if (!first || !last) return say('unsure', '가려짐')
    const [asked, drawn] = [minus(points[2], points[0]), minus(last, first)]
    if (Math.min(length(asked), length(drawn)) > 7 * cells && turned(asked, drawn) > TURNED) return say('off', '뻗은 방향이 다름')
    if (!middle) return say('unsure', '가려짐')
    if (!side) return say('unsure', '비스듬함')
    const bent = offLine([first, middle, last]) * side
    if (bent <= -(read[0] ? WRONG_SIDE : WRONG_SIDE_GUESSED) * cells) return say('off', '반대로 꺾임')
    return bent < BENT * cells ? say('unsure', '거의 펴짐') : { limb, lines, result: 'right' }
  })
}

/** The lines once their cut stands `x`, `y` cells elsewhere on its canvas. */
export function movedLines(lines: JointLines, x: number, y: number): JointLines {
  const move = <T extends JointPoint | null>(at: T): T => at && { ...at, x: at.x + x, y: at.y + y }
  const { model, read } = lines
  return { ...lines, model: [move(model[0]), move(model[1]), move(model[2])], read: [move(read[0]), move(read[1]), move(read[2])] }
}

/** What the person's 「이 레이어만 다시 그리기」 asks for a limb that is off, on the joints where the picture has its first one. */
export const jointRequest = ({ limb, side, model }: JointLines): string => `${jointWords({ limb, side, points: model })}. 이 관절 자리에 맞춰 다시 그려 주세요.`

const SIDES = ['오른쪽', '오른쪽 아래', '아래쪽', '왼쪽 아래', '왼쪽', '왼쪽 위', '위쪽', '오른쪽 위']
/** 「어깨 (48, 46), 팔꿈치 (43, 43), 손목 (38, 46), 팔꿈치는 어깨와 손목을 이은 선의 위쪽」. */
export function jointWords({ limb, points, side }: LimbModel): string {
  const names = limb.endsWith('arm') ? ['어깨', '팔꿈치', '손목'] : ['고관절', '무릎', '발목']
  const at = points.map(({ x, y }, i) => `${names[i]} (${Math.round(x)}, ${Math.round(y)})`).join(', ')
  if (!side) return at
  const line = minus(points[2], points[0])
  const way = Math.atan2(line.x * side, -line.y * side)
  const [first, middle, last] = names
  return `${at}, ${middle}${middle === '무릎' ? '은' : '는'} ${first}${first === '어깨' ? '와' : '과'} ${last}을 이은 선의 ${SIDES[(Math.round(way / (Math.PI / 4)) + 8) % 8]}`
}
