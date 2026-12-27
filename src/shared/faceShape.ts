/** W245: the geometry of a face's lines, the same for the screen, the pictures an AI gets and the checks. */
import { FACE_PARTS, type FaceEye, type FaceLine, type FaceOval, type FacePart, type FacePoint, type FaceValues } from './face'

export interface FaceSize { width: number; height: number }
/** Cells kept free between an ear and the picture's edge. */
const EDGE = 2
/** The widths below were set on a picture this wide. */
const DRAWN_AT = 192

const round = (value: number): number => Math.round(value * 10) / 10
const dist = (a: FacePoint, b: FacePoint): number => Math.hypot(a[0] - b[0], a[1] - b[1])
export const mixPoint = (a: FacePoint, b: FacePoint, t: number): FacePoint => [round(a[0] + (b[0] - a[0]) * t), round(a[1] + (b[1] - a[1]) * t)]
/** Cells set for a 192-wide picture, in this one. */
export const faceCells = (cells: number, { width }: FaceSize): number => cells * width / DRAWN_AT

/** The curve through the points (Catmull-Rom), a step or less of half a cell apart. */
export function faceCurve(line: FaceLine): FacePoint[] {
  const out: FacePoint[] = []
  for (let i = 1; i < line.length; i++) {
    const [a, b, c, d] = [line[Math.max(i - 2, 0)], line[i - 1], line[i], line[Math.min(i + 1, line.length - 1)]]
    const steps = 4 + Math.ceil(2 * dist(b, c))
    for (let j = i === 1 ? 0 : 1; j <= steps; j++) {
      const t = j / steps
      const at = (k: 0 | 1): number => b[k] + 0.5 * t * (c[k] - a[k] + t * (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k] + t * (3 * (b[k] - c[k]) - a[k] + d[k])))
      out.push([at(0), at(1)])
    }
  }
  return out
}

export const isShut = ({ upper, lower }: FaceEye): boolean => {
  const line = faceCurve(upper)
  return faceCurve(lower).every((p) => line.some((q) => dist(p, q) < 1.5))
}

// ── 귀 ─────────────────────────────────────────────────────

export const earRoot = (ear: FaceLine): FacePoint => mixPoint(ear[0], ear[ear.length - 1], 0.5)
/** The number of the point at the ear's tip. */
export function earTip(ear: FaceLine): number {
  const root = earRoot(ear)
  return ear.reduce((far, p, i) => i > 0 && i < ear.length - 1 && dist(p, root) > dist(ear[far], root) ? i : far, 1)
}
export const earLength = (ear: FaceLine): number => dist(ear[earTip(ear)], earRoot(ear))

function turnAbout([x, y]: FacePoint, [cx, cy]: FacePoint, angle: number): FacePoint {
  const [sin, cos] = [Math.sin(angle), Math.cos(angle)]
  return [round(cx + (x - cx) * cos - (y - cy) * sin), round(cy + (x - cx) * sin + (y - cy) * cos)]
}
const inner = (ear: FaceLine, move: (point: FacePoint, index: number) => FacePoint): FaceLine =>
  ear.map((point, i) => i === 0 || i === ear.length - 1 ? point : move(point, i))

/** Lays the ear over so that its tip points at `to`. Its roots and its length stay. */
export function swingEar(ear: FaceLine, to: FacePoint): FaceLine {
  const root = earRoot(ear), tip = ear[earTip(ear)]
  const angle = Math.atan2(to[1] - root[1], to[0] - root[0]) - Math.atan2(tip[1] - root[1], tip[0] - root[0])
  return inner(ear, (point) => turnAbout(point, root, angle))
}

/** Bends the outline at one point. The tip and the roots stay. */
export function bendEar(ear: FaceLine, index: number, to: FacePoint): FaceLine {
  return index === earTip(ear) ? ear : inner(ear, (point, i) => i === index ? [round(to[0]), round(to[1])] : point)
}

/** An ear part of the way from one place to another: its tip turns about the root, so it does not get shorter on the way, and the outline by the roots goes straight. */
export function earBetween(from: FaceLine, to: FaceLine, t: number): FaceLine {
  if (from.length !== to.length) return lineBetween(from, to, t)
  const [a, b] = [earRoot(from), earRoot(to)], root = mixPoint(a, b, t), tip = earTip(from), last = from.length - 1
  return from.map((point, i) => {
    if (i === 0 || i === from.length - 1) return mixPoint(point, to[i], t)
    const start = Math.atan2(point[1] - a[1], point[0] - a[0]), turn = Math.atan2(to[i][1] - b[1], to[i][0] - b[0]) - start
    const angle = start + t * Math.atan2(Math.sin(turn), Math.cos(turn)), far = dist(point, a) * (1 - t) + dist(to[i], b) * t
    const turned: FacePoint = [round(root[0] + far * Math.cos(angle)), round(root[1] + far * Math.sin(angle))]
    return mixPoint(mixPoint(point, to[i], t), turned, i <= tip ? i / tip : (last - i) / (last - tip))
  })
}

/** Shortens an ear that reaches the edge towards its root until it is inside, as an ear lying over looks shorter. */
export function insetEar(ear: FaceLine, { width, height }: FaceSize): FaceLine {
  const root = earRoot(ear), curve = faceCurve(ear)
  const fits = curve.flatMap((point) => [width, height].map((size, k) => {
    const from = root[k], gone = point[k] - from, room = gone < 0 ? from - EDGE : size - 1 - EDGE - from
    return Math.abs(gone) > room ? Math.max(room, 0) / Math.abs(gone) : 1
  }))
  const share = Math.min(...fits)
  return share < 1 ? inner(ear, (point) => mixPoint(root, point, share)) : ear
}

// ── 선 사이 ─────────────────────────────────────────────────

function pointAt(line: FaceLine, t: number): FacePoint {
  const at = t * (line.length - 1), i = Math.min(Math.floor(at), line.length - 1)
  return mixPoint(line[i], line[Math.min(i + 1, line.length - 1)], at - i)
}
/** Part of the way from one line to another; under 0 or over 1 goes past them. */
export function lineBetween(from: FaceLine, to: FaceLine, t: number): FaceLine {
  if (t === 0) return from
  if (t === 1) return to
  const count = Math.max(from.length, to.length)
  return Array.from({ length: count }, (_, i) => mixPoint(pointAt(from, i / (count - 1)), pointAt(to, i / (count - 1)), t))
}
export const ovalBetween = (from: FaceOval, to: FaceOval, t: number): FaceOval =>
  [0, 1, 2, 3].map((i) => round(from[i] + (to[i] - from[i]) * t)) as FaceOval

// ── 고개 ───────────────────────────────────────────────────

/** Every point of the head's own parts through `move`. `neck` and the shoulders stay. */
export function mapFace(values: FaceValues, move: (point: FacePoint) => FacePoint): FaceValues {
  const line = (points: FaceLine): FaceLine => points.map(move)
  const oval = ([x, y, rx, ry]: FaceOval): FaceOval => [...move([x, y]), rx, ry]
  const eye = ({ upper, lower, iris, brow }: FaceEye): FaceEye => ({ upper: line(upper), lower: line(lower), iris: oval(iris), brow: line(brow) })
  return {
    ...values, eyes: [eye(values.eyes[0]), eye(values.eyes[1])], nose: move(values.nose), chin: move(values.chin), mouth: values.mouth.map(line),
    cheeks: [oval(values.cheeks[0]), oval(values.cheeks[1])], axis: [move(values.axis[0]), move(values.axis[1])],
    teeth: values.teeth.map(line), tongue: values.tongue.map(line), drops: values.drops.map(line), wrinkle: values.wrinkle.map(line),
    jaw: [line(values.jaw[0]), line(values.jaw[1])], ears: values.ears.length ? [line(values.ears[0]), line(values.ears[1])] : []
  }
}

/** Where the head turns about: the middle of the neck, below the chin. */
export function headPivot({ neck, chin, head }: FaceValues): FacePoint {
  const x = chin[0] - head[0]
  return neck.reduce((near, p) => Math.abs(p[0] - x) < Math.abs(near[0] - x) ? p : near)
}

/** Moves and turns the head to `head`, the parts on it along. */
export function tiltHead(values: FaceValues, head: FaceValues['head']): FaceValues {
  const [dx, dy, deg] = values.head, [x, y, to] = head
  if (dx === x && dy === y && deg === to) return values
  const pivot = headPivot(values), from: FacePoint = [pivot[0] + dx, pivot[1] + dy]
  const angle = (to - deg) * Math.PI / 180
  return { ...mapFace(values, (point) => {
    const [px, py] = turnAbout(point, from, angle)
    return [round(px + x - dx), round(py + y - dy)]
  }), head }
}

/** A cheek's outline with its puff: the ends stay and the middle stands out, away from the face. */
export function jawLine({ jaw, puff, nose }: FaceValues, side: 0 | 1): FaceLine {
  const out = side ? 1 : -1, line = jaw[side]
  if (!puff[side] || line.length < 3) return line
  return line.map(([x, y], i) => {
    const share = Math.sin(Math.PI * i / (line.length - 1)) * puff[side]
    const away: FacePoint = [x - nose[0], y - nose[1]], far = Math.hypot(...away) || 1
    return [round(x + (Math.sign(away[0]) === out ? away[0] / far : out) * share), round(y + away[1] / far * share)]
  })
}

// ── 바뀐 부위와 바뀌는 곳 ───────────────────────────────────

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
const lids = ({ upper, lower, iris }: FaceEye): unknown => [upper, lower, iris]

/** The parts whose lines are not where they were. A moved head is 고개 alone: the rest went with it. */
export function changedParts(from: FaceValues, to: FaceValues): FacePart[] {
  const moved = !same(from.head, to.head)
  const a = moved ? tiltHead(from, to.head) : from
  const near = (p: unknown, q: unknown): boolean => moved ? close(p, q) : same(p, q)
  const changed: Record<FacePart, boolean> = {
    eye_l: !near(lids(a.eyes[0]), lids(to.eyes[0])), eye_r: !near(lids(a.eyes[1]), lids(to.eyes[1])),
    brow_l: !near(a.eyes[0].brow, to.eyes[0].brow), brow_r: !near(a.eyes[1].brow, to.eyes[1].brow),
    mouth: !near([a.mouth, a.teeth, a.tongue], [to.mouth, to.teeth, to.tongue]),
    cheek_l: a.puff[0] !== to.puff[0] || !near(a.cheeks[0], to.cheeks[0]), cheek_r: a.puff[1] !== to.puff[1] || !near(a.cheeks[1], to.cheeks[1]),
    ear_l: !near(a.ears[0] ?? [], to.ears[0] ?? []), ear_r: !near(a.ears[1] ?? [], to.ears[1] ?? []), head: moved
  }
  return FACE_PARTS.filter((part) => changed[part])
}
/** Numbers a turn rounded to a tenth more than once. */
function close(a: unknown, b: unknown): boolean {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 0.3
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => close(item, b[i]))
}

/** Marks the cells inside a closed outline and on it. */
export function fillShape(area: Uint8Array, { width, height }: FaceSize, outline: readonly FacePoint[]): void {
  if (!outline.length) return
  const mark = (x: number, y: number): void => { if (x >= 0 && y >= 0 && x < width && y < height) area[y * width + x] = 1 }
  for (const [x, y] of outline) mark(Math.round(x), Math.round(y))
  const ys = outline.map(([, y]) => y)
  for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(height - 1, Math.ceil(Math.max(...ys))); y++) {
    const cross: number[] = []
    outline.forEach(([ax, ay], i) => {
      const [bx, by] = outline[(i + 1) % outline.length]
      if (ay <= y !== by <= y) cross.push(ax + (y - ay) / (by - ay) * (bx - ax))
    })
    cross.sort((a, b) => a - b)
    for (let i = 1; i < cross.length; i += 2) for (let x = Math.ceil(cross[i - 1]); x <= cross[i]; x++) mark(x, y)
  }
}

/** The cells within `cells` of a marked one. */
export function growArea(area: Uint8Array, { width, height }: FaceSize, cells: number): Uint8Array {
  const out = area.slice(), reach = Math.ceil(cells)
  const disc: FacePoint[] = []
  for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) if (x * x + y * y <= cells * cells + cells / 2) disc.push([x, y])
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!area[y * width + x]) continue
    // A cell with marked cells all around adds nothing its neighbours do not.
    if (x && y && x < width - 1 && y < height - 1 && area[y * width + x - 1] && area[y * width + x + 1] && area[(y - 1) * width + x] && area[(y + 1) * width + x]) continue
    for (const [dx, dy] of disc) if (x + dx >= 0 && y + dy >= 0 && x + dx < width && y + dy < height) out[(y + dy) * width + x + dx] = 1
  }
  return out
}

function hull(points: readonly FacePoint[]): FacePoint[] {
  const sorted = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const half = (list: FacePoint[]): FacePoint[] => {
    const out: FacePoint[] = []
    for (const p of list) {
      while (out.length > 1) {
        const [o, a] = [out[out.length - 2], out[out.length - 1]]
        if ((a[0] - o[0]) * (p[1] - o[1]) - (a[1] - o[1]) * (p[0] - o[0]) > 0) break
        out.pop()
      }
      out.push(p)
    }
    return out.slice(0, -1)
  }
  return [...half(sorted), ...half(sorted.reverse())]
}
const ovalLine = ([x, y, rx, ry]: FaceOval): FacePoint[] =>
  Array.from({ length: 24 }, (_, i) => [x + rx * Math.cos(i * Math.PI / 12), y + ry * Math.sin(i * Math.PI / 12)])

/** The closed outline of an eye's opening. */
export const eyeShape = ({ upper, lower }: FaceEye): FacePoint[] => [...faceCurve(upper), ...faceCurve(lower).reverse()]

/**
 * 바뀌는 곳: the cells that may be painted again when the parts go through `states`, with what touches them. All the
 * face at once when `parts` is left out. 1 where a cell may change.
 */
export function faceArea(size: FaceSize, states: readonly FaceValues[], parts?: readonly FacePart[]): Uint8Array {
  const area = new Uint8Array(size.width * size.height)
  const cells = (count: number): number => faceCells(count, size)
  const add = (outline: readonly FacePoint[], around: number): void => {
    const shape = new Uint8Array(area.length)
    fillShape(shape, size, outline)
    growArea(shape, size, cells(around)).forEach((on, i) => { if (on) area[i] = 1 })
  }
  const wanted = (part: FacePart): boolean => !parts || parts.includes(part)
  const lines = (pick: (values: FaceValues) => FaceLine[]): FacePoint[] => states.flatMap((values) => pick(values).flatMap(faceCurve))
  if (!parts) {
    const face = [...lines(({ eyes, mouth, wrinkle }) => [...eyes.flatMap(({ upper, lower, brow }) => [upper, lower, brow]), ...mouth, ...wrinkle]),
      ...states.flatMap(({ cheeks }) => cheeks.flatMap(ovalLine))]
    add(hull(face), 8)
    // Clothes start right below the chin.
    const floor = Math.floor(Math.min(...states.map(({ chin }) => chin[1])) - cells(5))
    area.fill(0, Math.max(0, floor) * size.width)
  }
  for (const side of [0, 1] as const) {
    const [l, r] = [side === 0, side === 1]
    if (parts && wanted(l ? 'eye_l' : 'eye_r')) add(hull(lines(({ eyes }) => [eyes[side].upper, eyes[side].lower])), 4)
    if (parts && wanted(l ? 'brow_l' : 'brow_r')) add(hull(lines(({ eyes }) => [eyes[side].brow])), 4)
    if (wanted(r ? 'cheek_r' : 'cheek_l')) {
      if (parts) for (const { cheeks } of states) add(ovalLine(cheeks[side]), 3)
      if (states.some(({ puff }) => puff[side])) add(hull(lines((values) => [jawLine(values, side), values.jaw[side]])), 4)
    }
    if (wanted(l ? 'ear_l' : 'ear_r')) for (const { ears } of states) if (ears[side]) add(faceCurve(ears[side]), parts ? 4 : 8)
  }
  if (parts && wanted('mouth')) add(hull(lines(({ mouth, teeth, tongue }) => [...mouth, ...teeth, ...tongue])), 4)
  for (const { drops } of states) if (!parts) for (const drop of drops) add(faceCurve(drop), 3)
  return area
}
