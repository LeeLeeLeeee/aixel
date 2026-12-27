/** W245: 표정 모형을 끄는 규칙. 값만 받아 새 값을 돌려준다. */
import { FACE_PART_LABELS, type FaceLine, type FacePart, type FacePoint, type FaceValues } from '../../../shared/face'
import { bendEar, earLength, earRoot, earTip, insetEar, jawLine, swingEar, tiltHead } from '../../../shared/faceShape'

export interface FaceHandle { id: string; part: FacePart; at: FacePoint; label: string }
/** `ears`: the ears at rest. An ear that lies over looks shorter, down to half of that, and never longer. Without them the tip goes anywhere. */
export interface DragRoom { width: number; height: number; together: boolean; ears?: FaceValues['ears'] }

const PAIR: Partial<Record<FacePart, FacePart>> = { brow_l: 'brow_r', brow_r: 'brow_l', ear_l: 'ear_r', ear_r: 'ear_l', cheek_l: 'cheek_r', cheek_r: 'cheek_l' }
const TILT_MAX = 15
const PUFF_MAX = 8

const clamp = (value: number, min: number, max: number): number => Math.max(min, Math.min(max, value))
const round = (value: number): number => Math.round(value * 10) / 10
const far = (a: FacePoint, b: FacePoint): number => Math.hypot(a[0] - b[0], a[1] - b[1])
const middle = (line: FaceLine): FacePoint => line[Math.floor(line.length / 2)]
const side = (part: FacePart): 0 | 1 => part.endsWith('_r') ? 1 : 0

/** 선 위의 자리를 처음 0, 끝 1로. */
function along(line: FaceLine): number[] {
  const at = [0]
  for (let i = 1; i < line.length; i++) at.push(at[i - 1] + far(line[i - 1], line[i]))
  const whole = at[at.length - 1]
  return at.map((value) => whole ? value / whole : 0)
}
function push(line: FaceLine, dx: number, dy: number, weight: (t: number) => number): FaceLine {
  const at = along(line)
  return line.map(([x, y], i) => [round(x + dx * weight(at[i])), round(y + dy * weight(at[i]))])
}
/** 가운데가 가장 많이, 양 끝은 그대로. */
const bump = (t: number): number => Math.sin(Math.PI * t)

const cheekAt = (values: FaceValues, i: 0 | 1): FacePoint => middle(jawLine(values, i))
/** 고개 고리는 턱에서 눈 사이를 지나 머리 위에 뜬다. */
const headAt = ({ axis: [a, b], chin }: FaceValues): FacePoint => {
  const [x, y]: FacePoint = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
  const reach = far([x, y], chin) * 1.6
  const angle = Math.atan2(b[1] - a[1], b[0] - a[0]) - Math.PI / 2
  return [Math.max(4, x + Math.cos(angle) * reach), Math.max(4, y + Math.sin(angle) * reach)]
}
/** 귀 끝의 바로 앞 점. */
const foldOf = (ear: FaceLine): number => Math.max(1, earTip(ear) - 1)

/** 고른 부위의 손잡이. 눈은 두 쪽이 함께 나온다. */
export function faceHandles(values: FaceValues, part: FacePart): FaceHandle[] {
  const name = FACE_PART_LABELS[part]
  const one = (id: string, at: FacePoint, label: string, of = part): FaceHandle => ({ id, part: of, at, label })
  switch (part) {
    case 'eye_l': case 'eye_r': return values.eyes.flatMap((eye, i) => {
      const of: FacePart = i ? 'eye_r' : 'eye_l'
      const where = i ? '오른쪽' : '왼쪽'
      return [one('upper', middle(eye.upper), `${where} 윗눈꺼풀`, of), one('lower', middle(eye.lower), `${where} 아랫눈꺼풀`, of),
        one('iris', [eye.iris[0], eye.iris[1]], `${where} 눈동자`, of)]
    })
    case 'brow_l': case 'brow_r': {
      const { brow } = values.eyes[side(part)]
      const [first, last] = [brow[0], brow[brow.length - 1]]
      const [inner, outer] = side(part) ? [first, last] : [last, first]
      return [one('inner', inner, `${name} 안쪽 끝`), one('outer', outer, `${name} 바깥 끝`)]
    }
    case 'mouth': {
      const top = values.mouth[0]
      const [x, y] = middle(top)
      return [one('left', top[0], '왼쪽 입꼬리'), one('right', top[top.length - 1], '오른쪽 입꼬리'), one('bend', [x, y], '입 가운데'),
        one('open', values.mouth.length > 1 ? middle(values.mouth[values.mouth.length - 1]) : [x, y + 5], '아랫입술')]
    }
    case 'ear_l': case 'ear_r': {
      const ear = values.ears[side(part)]
      return ear ? [one('tip', ear[earTip(ear)], `${name} 끝`), one('fold', ear[foldOf(ear)], `${name} 휘는 자리`)] : []
    }
    case 'cheek_l': case 'cheek_r': return [one('puff', cheekAt(values, side(part)), name)]
    case 'head': return [one('tilt', headAt(values), name)]
  }
}

function moveEyes(values: FaceValues, id: string, dx: number, dy: number): FaceValues {
  const eyes = values.eyes.map((eye) => {
    if (id === 'iris') return { ...eye, iris: [round(eye.iris[0] + dx), round(eye.iris[1] + dy), eye.iris[2], eye.iris[3]] }
    const gap = Math.max(0, middle(eye.lower)[1] - middle(eye.upper)[1])
    return id === 'upper' ? { ...eye, upper: push(eye.upper, 0, Math.min(dy, gap), bump) } : { ...eye, lower: push(eye.lower, 0, Math.max(dy, -gap), bump) }
  }) as FaceValues['eyes']
  return { ...values, eyes }
}

function moveMouth(values: FaceValues, id: string, dx: number, dy: number): FaceValues {
  if (id !== 'open') {
    const weight = id === 'left' ? (t: number) => 1 - t : id === 'right' ? (t: number) => t : bump
    const inner = (line: FaceLine): FaceLine => push(line, dx, dy, () => 0.5)
    return { ...values, mouth: values.mouth.map((line) => push(line, dx, dy, weight)), teeth: values.teeth.map(inner), tongue: values.tongue.map(inner) }
  }
  // 다문 입의 한 선은 벌리는 순간 두 입술이 된다.
  const lines = values.mouth.length > 1 ? values.mouth : [values.mouth[0], values.mouth[0]]
  const low = lines[lines.length - 1]
  const down = Math.max(dy, middle(lines[0])[1] - middle(low)[1])
  if (down <= 0 && values.mouth.length === 1) return values
  return { ...values, mouth: [...lines.slice(0, -1), push(low, 0, down, bump)], tongue: values.tongue.map((line) => push(line, 0, down, () => 1)) }
}

/** The ear as long as its tip needs to come to `to`. */
function reach(ear: FaceLine, to: FacePoint, rest: FaceLine | undefined): FaceLine {
  const [cx, cy] = earRoot(ear), now = earLength(ear), far = Math.hypot(to[0] - cx, to[1] - cy)
  const k = (rest ? clamp(far, earLength(rest) / 2, Math.max(now, earLength(rest))) : far) / now
  return ear.map(([x, y], n) => n === 0 || n === ear.length - 1 ? [x, y] : [round(cx + (x - cx) * k), round(cy + (y - cy) * k)])
}

function moveEar(values: FaceValues, i: 0 | 1, id: string, dx: number, dy: number, room: DragRoom): FaceValues {
  const ear = values.ears[i]
  if (!ear) return values
  const index = id === 'tip' ? earTip(ear) : foldOf(ear)
  const to: FacePoint = [ear[index][0] + dx, ear[index][1] + dy]
  const moved = insetEar(id === 'tip' ? reach(swingEar(ear, to), to, room.ears?.[i]) : bendEar(ear, index, to), room)
  return { ...values, ears: values.ears.map((old, at) => at === i ? moved : old) as FaceValues['ears'] }
}

function tilt(values: FaceValues, dx: number, dy: number): FaceValues {
  const [x, y] = headAt(values)
  const [cx, cy] = values.chin
  const turn = (Math.atan2(y + dy - cy, x + dx - cx) - Math.atan2(y - cy, x - cx)) * 180 / Math.PI
  const [right, down, degrees] = values.head
  return tiltHead(values, [right, down, clamp(round(degrees + turn), -TILT_MAX, TILT_MAX)])
}

function moveOne(values: FaceValues, { id, part }: Pick<FaceHandle, 'id' | 'part'>, dx: number, dy: number, room: DragRoom): FaceValues {
  const i = side(part)
  switch (part) {
    case 'eye_l': case 'eye_r': return moveEyes(values, id, dx, dy)
    case 'brow_l': case 'brow_r': {
      const first = (id === 'outer') !== (i === 1)
      const eyes = values.eyes.map((eye, at) => at === i ? { ...eye, brow: push(eye.brow, dx, dy, (t) => first ? 1 - t : t) } : eye)
      return { ...values, eyes: eyes as FaceValues['eyes'] }
    }
    case 'mouth': return moveMouth(values, id, dx, dy)
    case 'ear_l': case 'ear_r': return moveEar(values, i, id, dx, dy, room)
    case 'cheek_l': case 'cheek_r': return { ...values, puff: values.puff.map((cells, at) => at === i ? round(clamp(cells + (i ? dx : -dx), 0, PUFF_MAX)) : cells) as FaceValues['puff'] }
    case 'head': return tilt(values, dx, dy)
  }
}

/** 손잡이를 (dx, dy)칸 끈 값. `together`면 반대쪽도 거울처럼 움직인다. */
export function dragFace(values: FaceValues, handle: Pick<FaceHandle, 'id' | 'part'>, dx: number, dy: number, room: DragRoom): FaceValues {
  const next = moveOne(values, handle, dx, dy, room)
  if (!room.together) return next
  const other = PAIR[handle.part]
  if (other) return moveOne(next, { ...handle, part: other }, -dx, dy, room)
  if (handle.id === 'left' || handle.id === 'right') return moveOne(next, { ...handle, id: handle.id === 'left' ? 'right' : 'left' }, -dx, dy, room)
  return next
}

/** 손잡이 옆에 보이는 말: 「왼쪽 귀 끝 7칸 아래」. */
export function dragWords(before: FaceValues, after: FaceValues, { id, part, label }: Pick<FaceHandle, 'id' | 'part' | 'label'>): string {
  if (part === 'head') {
    const turn = Math.round(after.head[2] - before.head[2])
    return turn ? `고개 ${Math.abs(turn)}도 ${turn > 0 ? '오른쪽' : '왼쪽'}` : label
  }
  if (id === 'puff') {
    const more = Math.round(after.puff[side(part)] - before.puff[side(part)])
    return more ? `${label} ${Math.abs(more)}칸 ${more > 0 ? '부풀림' : '줄임'}` : label
  }
  const lip = (values: FaceValues): FacePoint => middle(values.mouth[values.mouth.length - 1])
  const at = (values: FaceValues): FacePoint => id === 'open' ? lip(values) : faceHandles(values, part).find((handle) => handle.id === id && handle.part === part)!.at
  const [a, b] = [at(before), at(after)]
  const [dx, dy] = [Math.round(b[0] - a[0]), Math.round(b[1] - a[1])]
  return [label, dy ? `${Math.abs(dy)}칸 ${dy > 0 ? '아래' : '위'}` : '', dx ? `${Math.abs(dx)}칸 ${dx > 0 ? '오른쪽' : '왼쪽'}` : ''].filter(Boolean).join(' ')
}

/** 누른 자리의 부위: 4칸 안의 가장 가까운 선, 없으면 눈과 귀의 안쪽이나 볼, 머리 위 고리. */
export function partAt(values: FaceValues, at: FacePoint): FacePart | null {
  const gap = (line: FaceLine): number => Math.min(...line.map((p, i) => {
    const q = line[i + 1] ?? p
    const size = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2
    const t = size ? clamp(((at[0] - p[0]) * (q[0] - p[0]) + (at[1] - p[1]) * (q[1] - p[1])) / size, 0, 1) : 0
    return far(at, [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t])
  }))
  const inside = (line: FaceLine): boolean => line.reduce((odd, [x, y], i) => {
    const [px, py] = line[(i || line.length) - 1]
    return y > at[1] !== py > at[1] && at[0] < (px - x) * (at[1] - y) / (py - y) + x ? !odd : odd
  }, false)
  if (far(at, headAt(values)) <= 6) return 'head'
  const eye = (i: number): FacePart => i ? 'eye_r' : 'eye_l'
  const ears = values.ears.map((ear, i): [FacePart, FaceLine] => [i ? 'ear_r' : 'ear_l', ear])
  const lines: [FacePart, FaceLine][] = [
    ...values.eyes.flatMap(({ upper, lower, brow }, i): [FacePart, FaceLine][] => [[eye(i), upper], [eye(i), lower], [i ? 'brow_r' : 'brow_l', brow]]),
    ...values.mouth.map((line): [FacePart, FaceLine] => ['mouth', line]), ...ears
  ]
  const [part, distance] = lines.map(([of, line]): [FacePart, number] => [of, gap(line)]).reduce((best, one) => one[1] < best[1] ? one : best)
  if (distance <= 4) return part
  const loops: [FacePart, FaceLine][] = [...values.eyes.map(({ upper, lower }, i): [FacePart, FaceLine] => [eye(i), [...upper, ...[...lower].reverse()]]), ...ears]
  const held = loops.find(([, line]) => inside(line))
  if (held) return held[0]
  const cheek = values.cheeks.findIndex(([x, y, rx, ry]) => ((at[0] - x) / (rx + 3)) ** 2 + ((at[1] - y) / (ry + 3)) ** 2 <= 1)
  return cheek < 0 ? null : cheek ? 'cheek_r' : 'cheek_l'
}
