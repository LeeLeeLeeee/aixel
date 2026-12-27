/**
 * W245: the first timing of an expression. Each step says how far every part has gone from 평온 (0) to the peak (1);
 * under 0 it leans back first, over 1 it goes past and settles. Read from the ten expressions made in W241.
 */
import { FACE_LIMITS, type FaceCut, type FaceEye, type FaceLine, type FaceMotion, type FacePoint, type FaceTiming, type FaceValues } from './face'
import { earBetween, earLength, earTip, faceCells, insetEar, isShut, lineBetween, mixPoint, ovalBetween, tiltHead, type FaceSize } from './faceShape'

interface Step {
  eye: number
  mouth: number
  /** Nose, cheeks, blush. */
  face: number
  ear: number
  /** Past the head's own way to the peak: cells down, cells right, degrees. */
  down?: number
  right?: number
  turn?: number
  shoulder?: number
  /** How far the upper lid has come down on the lower. */
  blink?: number
  /** The brow goes its own way: before the lids when a face lets go. */
  brow?: number
  /** Cells a shutting eye is lower than its last place. */
  lidDown?: number
  /** Follows its own way: how far the irises have gone. */
  gaze?: number
  puff?: number
  /** Cells a tear has run down. */
  tear?: number
  tremble?: number
}
interface Timing {
  /** The step that is the peak, from 1. */
  peak: number
  steps: Step[]
  /** Step and ms, as played. */
  play: [number, number][]
}

const REST: Step = { eye: 0, mouth: 0, face: 0, ear: 0 }
const PEAK: Step = { eye: 1, mouth: 1, face: 1, ear: 1 }
const step = (eye: number, mouth: number, face: number, ear: number, more: Omit<Step, 'eye' | 'mouth' | 'face' | 'ear'> = {}): Step => ({ eye, mouth, face, ear, ...more })

const TIMINGS: Record<FaceTiming, Timing> = {
  surprise: {
    peak: 5,
    steps: [REST, step(-.12, 0, 0, 0, { blink: .42 }), step(.85, .18, .3, .4, { down: -1 }),
      step(1.1, .85, 1, 1, { down: -2, shoulder: -1 }), PEAK, step(.86, .95, .9, .96),
      step(.48, .7, .56, .63), step(.12, .21, .22, .18)],
    play: [[1, 280], [2, 60], [3, 50], [4, 80], [5, 640], [6, 130], [7, 120], [8, 90], [1, 150]]
  },
  smile: {
    peak: 6,
    steps: [REST, step(-.11, 0, 0, 0), step(.49, -.08, 0, 0), step(.92, .43, .36, 0), step(1.12, 1.1, 1.08, .64, { down: -1 }), PEAK,
      { ...PEAK, blink: .53 }, { ...PEAK, blink: 1 }, step(.58, .8, .63, .79), step(.15, .23, .2, .22)],
    play: [[1, 300], [2, 80], [3, 60], [4, 70], [5, 70], [6, 380], [7, 110], [8, 150], [7, 100], [6, 380], [9, 80], [10, 80], [1, 140]]
  },
  laugh: {
    peak: 7,
    steps: [REST, step(-.12, 0, 0, 0), step(.54, -.04, -.07, 0, { down: 1 }), step(1, .31, 0, 0, { down: 1, shoulder: 1, lidDown: 7 }), step(1, .76, .5, .23, { down: 1, lidDown: 3 }),
      step(1, 1.04, 1.03, .81, { down: -1, shoulder: -1, turn: -.5 }), PEAK, { ...PEAK, down: 3, shoulder: 3 }, step(.65, .55, .54, .85, { down: 2, shoulder: 2 }), step(.17, .12, .14, .28)],
    play: [[1, 300], [2, 100], [3, 60], [4, 60], [5, 60], [6, 80], [7, 230], [8, 170], [7, 230], [8, 170], [7, 230], [8, 170], [7, 250], [9, 80], [10, 80], [1, 130]]
  },
  angry: {
    peak: 6,
    steps: [REST, step(-.14, 0, 0, 0), step(.52, -.05, 0, 0, { blink: .42 }), step(.95, .47, .19, 0, { down: 1 }), step(1.08, 1.06, 1.1, .67, { down: 1, puff: 1.18 }), PEAK,
      { ...PEAK, right: -1 }, { ...PEAK, right: 1 }, step(.85, .8, .55, .87, { brow: .45 }), step(.19, .28, .2, .25)],
    play: [[1, 300], [2, 100], [3, 60], [4, 60], [5, 70], [6, 350], [7, 50], [8, 50], [7, 50], [8, 50], [6, 560], [9, 80], [10, 80], [1, 140]]
  },
  sad: {
    peak: 6,
    steps: [REST, step(-.09, 0, 0, 0), step(.46, -.04, 0, 0, { blink: .56 }), step(.81, .42, .25, 0, { down: 1, blink: 1 }), step(1.04, 1.05, 1.1, .63, { down: 1, turn: .5 }), PEAK,
      { ...PEAK, tear: 1, tremble: 1 }, { ...PEAK, tear: 4, tremble: -1 }, { ...PEAK, tear: 9, tremble: 1 }, step(.75, .6, .58, .68, { brow: .4 }), step(.25, .2, .2, .12, { brow: .1 })],
    play: [[1, 300], [2, 120], [3, 80], [4, 60], [5, 80], [6, 830], [7, 140], [8, 110], [9, 150], [6, 690], [10, 80], [11, 80], [1, 280]]
  },
  contempt: {
    peak: 7,
    steps: [REST, step(-.08, 0, 0, 0, { gaze: 0 }), step(.08, 0, 0, 0, { gaze: .88 }), step(.57, .06, .05, 0, { blink: .34, gaze: 1 }), step(.91, .31, .65, .13), step(1.02, .73, 1.06, .61), PEAK,
      step(1, 1.1, 1.06, .92), step(.72, .7, .77, .86, { blink: .34 }), step(.18, .25, .22, .27)],
    play: [[1, 300], [2, 90], [3, 130], [4, 80], [5, 140], [6, 160], [8, 80], [7, 810], [8, 110], [7, 210], [9, 80], [10, 80], [1, 130]]
  }
}

type Made = Pick<FaceMotion, 'cuts' | 'values' | 'peak' | 'hold'>
const slide = (line: FaceLine, [dx, dy]: FacePoint): FaceLine => line.map(([x, y]) => [x + dx, y + dy])
/** A move this small is still one cell on a smaller picture. */
const move = (cells: number, size: FaceSize): number => Math.sign(cells) * Math.max(Math.sign(Math.abs(cells)), Math.round(faceCells(Math.abs(cells), size)))
const clamp = (value: number): number => Math.max(0, Math.min(1, value))
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t

function eyeAt(from: FaceEye, to: FaceEye, { eye, brow: browAt = eye, gaze, blink, lidDown = 0 }: Step, size: FaceSize): FaceEye {
  const shut = isShut(to), way = shut ? clamp(eye) : eye
  const brow = lineBetween(from.brow, to.brow, browAt)
  let upper = lineBetween(from.upper, to.upper, way), lower = lineBetween(from.lower, to.lower, way)
  const iris = ovalBetween(from.iris, to.iris, clamp(gaze ?? eye))
  if (shut && way === 1) [upper, lower] = [upper, lower].map((line) => slide(line, [0, faceCells(lidDown, size)]))
  if (blink) upper = lineBetween(upper, lower, blink)
  return { brow, upper, lower: blink === 1 ? upper : lower, iris: [iris[0], iris[1], ...(eye > .62 && !shut ? to.iris : from.iris).slice(2)] as FaceEye['iris'] }
}

/** The lines of one step on the way from 평온 to the peak. */
function valuesAt(rest: FaceValues, peak: FaceValues, at: Step, size: FaceSize): FaceValues {
  const { mouth, face, ear, down = 0, right = 0, turn = 0, tear = 0, tremble = 0 } = at
  const lips = (mouth <= 0 ? rest.mouth : peak.mouth.length >= rest.mouth.length ? peak.mouth : rest.mouth)
    .map((_, i) => lineBetween(rest.mouth[i] ?? rest.mouth[0], peak.mouth[i] ?? peak.mouth[0], mouth))
  if (tremble) lips[0] = lips[0].map((point, i) => i && i < lips[0].length - 1 ? [point[0], point[1] + tremble] : point)
  const inside = rest.mouth[0][Math.floor(rest.mouth[0].length / 2)]
  const grown = (lines: FaceLine[], from: number): FaceLine[] => mouth > from ? lines.map((line) => line.map((point) => mixPoint(inside, point, mouth))) : []
  const way = clamp(face)
  const head = ([0, 1, 2] as const).map((i) => rest.head[i] + (peak.head[i] - rest.head[i]) * way) as FaceValues['head']
  const values: FaceValues = {
    ...rest, head,
    eyes: [eyeAt(rest.eyes[0], peak.eyes[0], at, size), eyeAt(rest.eyes[1], peak.eyes[1], at, size)],
    nose: mixPoint(rest.nose, peak.nose, face), chin: mixPoint(rest.chin, peak.chin, face), mouth: lips,
    cheeks: [ovalBetween(rest.cheeks[0], peak.cheeks[0], face), ovalBetween(rest.cheeks[1], peak.cheeks[1], face)],
    blush: Math.max(0, Math.round(100 * lerp(rest.blush, peak.blush, face)) / 100),
    axis: [mixPoint(rest.axis[0], peak.axis[0], clamp(at.eye)), mixPoint(rest.axis[1], peak.axis[1], clamp(at.eye))],
    teeth: grown(peak.teeth, .55), tongue: grown(peak.tongue, .45),
    // A tear swells from where it starts; it does not come whole.
    drops: mouth > .35 ? peak.drops.map((drop) => slide(drop.map((point) => mixPoint(drop[0], point, clamp(mouth))), [0, faceCells(tear, size)])) : [],
    wrinkle: face > .6 ? peak.wrinkle : [], notes: face > .5 ? peak.notes : {},
    jaw: [lineBetween(rest.jaw[0], peak.jaw[0], face), lineBetween(rest.jaw[1], peak.jaw[1], face)],
    puff: [0, 1].map((i) => Math.round(10 * peak.puff[i] * Math.max(0, at.puff ?? face)) / 10) as FaceValues['puff'],
    ears: rest.ears.length && peak.ears.length ? [earBetween(rest.ears[0], peak.ears[0], ear), earBetween(rest.ears[1], peak.ears[1], ear)] : [],
    shoulder: Math.round(lerp(rest.shoulder, peak.shoulder, way)) + move(at.shoulder ?? 0, size)
  }
  // Pictures move by whole cells: the lines go exactly as far as the head does.
  // An ear is moved in first: a cut that is the peak with the head moved stays just that.
  return tiltHead(keepEars(values, size), [
    Math.round(head[0]) + move(right, size), Math.round(head[1]) + move(down, size), Math.round(2 * (head[2] + (rest.ears.length ? turn : 0))) / 2
  ])
}
const keepEars = (values: FaceValues, size: FaceSize): FaceValues =>
  values.ears.length ? { ...values, ears: [insetEar(values.ears[0], size), insetEar(values.ears[1], size)] } : values

/** Lines halfway between two cuts next to each other. */
function valuesBetween(a: FaceValues, b: FaceValues, t: number, size: FaceSize): FaceValues {
  const half: Step = { eye: t, mouth: t, face: t, ear: t }
  const mouth = a.mouth.length >= b.mouth.length ? a : b
  const values = valuesAt(a, b, half, size)
  return { ...values, mouth: mouth.mouth.map((_, i) => lineBetween(a.mouth[i] ?? a.mouth[0], b.mouth[i] ?? b.mouth[0], t)),
    teeth: mouth.teeth, tongue: mouth.tongue, drops: t < .5 ? a.drops : b.drops, wrinkle: a.wrinkle.length ? a.wrinkle : b.wrinkle }
}

const extent = (lines: readonly FaceLine[]): number => {
  const ys = lines.flatMap((line) => line.map(([, y]) => y))
  return ys.length ? Math.max(...ys) - Math.min(...ys) : 0
}
/** The cuts where a tear comes or goes whole, against the cut before. */
export function suddenTears({ cuts, values }: Pick<Made, 'cuts' | 'values'>): string[] {
  const full = Math.max(...Object.values(values).map(({ drops }) => extent(drops)))
  return cuts.flatMap((cut, i) => {
    const sizes = i && [cuts[i - 1], cut].map((one) => extent(values[drawnCut(one)].drops))
    return sizes && Math.min(...sizes) === 0 && Math.max(...sizes) > .9 * full && full > 1 ? [cut.id] : []
  })
}

export const drawnCut = (cut: FaceCut): string => cut.same ?? cut.id
/** How far (cells) the ear that moves most goes from one picture to another, as a share of its length. */
export function earJump(a: FaceValues, b: FaceValues): number {
  return Math.max(0, ...a.ears.map((ear, i) => {
    const other = b.ears[i]
    if (!other) return 0
    // The tip is the same point of both outlines, whichever of the two shows it better.
    const gone = [earTip(ear), earTip(other)].map((tip) => Math.hypot(ear[tip][0] - (other[tip] ?? ear[tip])[0], ear[tip][1] - (other[tip] ?? ear[tip])[1]))
    return Math.min(...gone) / Math.max(earLength(ear), earLength(other))
  }))
}
/** An ear that goes more than this share of its length in one cut gets cuts between, two at most: a person adds more. */
export const EAR_STEP = 1 / 3
const MOST_BETWEEN = 2

const newId = (cuts: readonly FaceCut[], letter: string): string =>
  `${letter}${1 + Math.max(0, ...cuts.map(({ id }) => id[0] === letter ? Number(id.slice(1)) : 0))}`

/**
 * Times for two cuts with `count` more between them, in tens of ms. Cuts alike share evenly, the rest in the middle:
 * 80 and 80 with one between is 50, 60, 50. Beside a held cut the new ones go by as fast as the shorter, and the hold stays.
 */
function shares(before: number, after: number, count: number): number[] {
  const total = before + after, even = Math.floor(total / (count + 2) / 10) * 10
  const each = Math.max(FACE_LIMITS.ms, Math.min(even, before, after)), times = Array<number>(count + 2).fill(each)
  times[each >= even ? Math.floor((count + 1) / 2) : before > after ? 0 : count + 1] += total - each * (count + 2)
  return times
}

/** Puts `count` cuts between the cut at `index` and the next, all of them in the time those two had. */
function insertCuts(made: Made, index: number, count: number, size: FaceSize): Made {
  const cuts = made.cuts.map((cut) => ({ ...cut })), [before, after] = [cuts[index], cuts[index + 1]]
  const needed = FACE_LIMITS.ms * (count + 2) - before.ms - after.ms
  if (needed > 0) {
    // The longest cut elsewhere lends what is missing, so the whole keeps its length.
    const lender = cuts.filter((cut) => cut !== before && cut !== after).reduce<FaceCut | null>((long, cut) => !long || cut.ms > long.ms ? cut : long, null)
    if (!lender || lender.ms - needed < FACE_LIMITS.ms) throw new Error(`이 두 컷은 ${FACE_LIMITS.ms}ms보다 짧게 나눌 수 없습니다`)
    lender.ms -= needed
    before.ms += needed
  }
  const times = shares(before.ms, after.ms, count)
  const values = { ...made.values }, [a, b] = [values[drawnCut(before)], values[drawnCut(after)]]
  before.ms = times[0]
  after.ms = times[count + 1]
  const added: FaceCut[] = []
  for (let i = 1; i <= count; i++) {
    const id = newId([...cuts, ...added], 'm')
    values[id] = valuesBetween(a, b, i / (count + 1), size)
    added.push({ id, ms: times[i] })
  }
  return { ...made, values, cuts: [...cuts.slice(0, index + 1), ...added, ...cuts.slice(index + 1)] }
}

/** The cuts, times and lines an expression starts with. The first and last cut are 평온, `peak` is the peak's picture. */
export function faceMotion(rest: FaceValues, peak: FaceValues, timing: FaceTiming, size: FaceSize): Made {
  const { steps, play, peak: top } = TIMINGS[timing]
  const seen = new Set<number>()
  const cuts = play.map(([number, ms], i): FaceCut => {
    if (seen.has(number)) return { id: `r${i + 1}`, ms, same: `c${number}` }
    seen.add(number)
    return { id: `c${number}`, ms }
  })
  const at = cuts.flatMap((cut) => drawnCut(cut) === `c${top}` ? [cut.id] : [])
  let made: Made = {
    cuts, peak: `c${top}`, hold: [at[0], at[at.length - 1]],
    values: Object.fromEntries(steps.map((one, i) => [`c${i + 1}`, one === REST ? rest : one === PEAK ? peak : valuesAt(rest, peak, one, size)]))
  }
  const between = new Map<string, string[]>()
  for (let i = 0; i < made.cuts.length - 1; i++) {
    const [a, b] = [drawnCut(made.cuts[i]), drawnCut(made.cuts[i + 1])]
    const jump = earJump(made.values[a], made.values[b])
    if (jump < EAR_STEP) continue
    const count = Math.min(MOST_BETWEEN, Math.ceil(jump / EAR_STEP + 1e-9) - 1 || 1)
    const there = between.get(`${b} ${a}`) ?? between.get(`${a} ${b}`)
    if (!there && Object.keys(made.values).length + count > FACE_LIMITS.pictures) continue
    made = insertCuts(made, i, count, size)
    const added = made.cuts.slice(i + 1, i + 1 + count)
    if (there) {
      // The same way was already drawn once: play those pictures again.
      const back = between.has(`${a} ${b}`) ? there : [...there].reverse()
      added.forEach((cut, k) => {
        delete made.values[cut.id]
        cut.same = back[k]
      })
    } else between.set(`${a} ${b}`, added.map(({ id }) => id))
    i += count
  }
  return made
}

/** 「＋ 사이 컷」: a cut to draw between this one and the next. */
export function splitCut<T extends Made>(motion: T, after: string, size: FaceSize): T {
  const index = motion.cuts.findIndex(({ id }) => id === after)
  if (index < 0 || index === motion.cuts.length - 1) throw new Error('뒤에 컷이 있는 자리를 골라 주세요')
  if (Object.keys(motion.values).length >= FACE_LIMITS.pictures) throw new Error(`한 표정의 그림은 ${FACE_LIMITS.pictures}장까지입니다`)
  if (motion.cuts.length >= FACE_LIMITS.cuts) throw new Error(`한 표정은 ${FACE_LIMITS.cuts}컷까지 재생합니다`)
  return { ...motion, ...insertCuts(motion, index, 1, size) }
}

/** Takes a cut out; the cuts beside it share its time. The first, the last and the peak's picture stay. */
export function dropCut<T extends Made>(motion: T, id: string): T {
  const index = motion.cuts.findIndex((cut) => cut.id === id), cut = motion.cuts[index]
  if (!cut || index === 0 || index === motion.cuts.length - 1) throw new Error('첫 컷과 끝 컷은 뺄 수 없습니다')
  if (cut.id === motion.peak) throw new Error('정점은 뺄 수 없습니다')
  const cuts = motion.cuts.map((one) => ({ ...one })), half = Math.round(cut.ms / 20) * 10
  cuts[index - 1].ms += half
  cuts[index + 1].ms += cut.ms - half
  cuts.splice(index, 1)
  const values = { ...motion.values }
  if (!cut.same) {
    // Its picture lives on in the first cut that shows it again.
    const [heir, ...rest] = cuts.filter(({ same }) => same === id)
    if (heir) {
      values[heir.id] = values[id]
      delete heir.same
      for (const one of rest) one.same = heir.id
    }
    delete values[id]
  }
  const peaks = cuts.filter(cut => drawnCut(cut) === motion.peak)
  const hold = motion.hold.map((end, i) => end === id ? peaks[i ? peaks.length - 1 : 0].id : end) as FaceMotion['hold']
  return { ...motion, cuts, values, hold }
}

/** Drags the edge after the cut at `index` to make it `ms` long; the next cut gives or takes the difference. */
export function moveEdge(cuts: readonly FaceCut[], index: number, ms: number): FaceCut[] {
  const both = cuts[index].ms + cuts[index + 1].ms
  const first = Math.round(Math.max(FACE_LIMITS.ms, Math.min(both - FACE_LIMITS.ms, ms)))
  return cuts.map((cut, i) => i === index ? { ...cut, ms: first } : i === index + 1 ? { ...cut, ms: both - first } : cut)
}
