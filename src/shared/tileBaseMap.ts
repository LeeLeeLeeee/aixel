/**
 * W82 T3: 바탕과 장식 — a material's variants (변형 1 = 메인, 2–5 = 변형) mixed on a test map by ratio, with pinned cells
 * and a decoration layer. Tilesets snapshot the confirmed ratio and opt-in terrain pictures from this material.
 *
 * What is stored is the rule, not the drawn result: the ratio, a seed, the pinned cells and the decoration cells. Each
 * cell's variant is drawn from (seed, x, y) alone, so 다시 섞기 (seed + 1) redraws every cell that is not pinned and
 * leaves pins and decorations where they are, and growing the map keeps the cells that were there.
 */
import { validTerrainPictureRule, type TerrainPictureRule } from './terrainDetail'
import { MATERIAL_VARIANT_LIMIT } from './tileKinds'
import { TEST_MAP_HISTORY, testMapSizeProblem, type TestMapGrow } from './tileTestMap'

export type DecoPassage = 'open' | 'blocked'
export type DecoCollision = 'none' | 'cell'
/** 결정 12/16: 반응 없음 · 밟기 · 조사 to start with. */
export type DecoReaction = 'none' | 'step' | 'inspect'

export const DECO_PASSAGE_LABELS: Readonly<Record<DecoPassage, string>> = { open: '그대로', blocked: '막힘' }
export const DECO_COLLISION_LABELS: Readonly<Record<DecoCollision, string>> = { none: '없음', cell: '한 칸' }
export const DECO_REACTION_LABELS: Readonly<Record<DecoReaction, string>> = { none: '없음', step: '밟기', inspect: '조사' }

export interface BaseDeco {
  id: string
  name: string
  /** The decoration's picture, a PNG blob of the material asset (transparent around the drawing). */
  picture: { hash: string; ext: 'png' }
  passage: DecoPassage
  collision: DecoCollision
  reaction: DecoReaction
  /** The game's action for 밟기 / 조사, e.g. `gravel_step`. */
  actionKey: string
  terrain?: TerrainPictureRule
}

export interface BaseMapState {
  cols: number
  rows: number
  /** How often each variant is drawn, in %, one per variant of the material (index 0 = 메인). */
  weights: number[]
  seed: number
  /**
   * Where cell (0, 0) sits in the draw: growing the map left or up moves the old cells, and this moves with them, so a
   * cell keeps its variant. Missing in files saved before it (= 0, 0).
   */
  origin?: { x: number; y: number }
  /**
   * Cell index → variant: a stamped cell keeps its variant through 다시 섞기. A pin to a variant the material does not
   * have now (it has fewer since) stays in the file and is drawn by the ratio until that variant is back.
   */
  pins: Record<string, number>
  decos: BaseDeco[]
  /** Cell index → decoration id. */
  deco: Record<string, string>
}

export interface BaseMapFile extends BaseMapState {
  schemaVersion: 1
  revision: number
  /** 「바탕 · 장식 확정」: when and at which revision; a later change clears it. */
  confirmed: { at: string; revision: number } | null
  /**
   * The ratio last used with another variant count, by count: a material that loses a variant and gets it back has its
   * old ratio again. Missing in files saved before it.
   */
  ratios?: Record<string, number[]>
  undo: BaseMapState[]
  redo: BaseMapState[]
}

export interface BaseMapView {
  map: BaseMapFile
  tileSize: number
  /** The material's variants (its 마무리 draft, else its newest version), or empty before 마무리 has any. */
  variants: string[]
  /** The 마무리 frame of each variant, so 「고른 무늬 원본 고치기」 opens that one. */
  variantIds: string[]
  variantsFrom: string | null
  /** Decoration pictures by id (data URLs). */
  decoPictures: Record<string, string>
  decoPaletteProblems: Record<string, string>
  tilePack?: { room: string; width: number; height: number; cellWidth: number; cellHeight: number
    repeats: { x: number; y: number; id: string }[]
    notices: string[]; pictures: { id: string; name: string; url: string }[] }
}

export const BASE_MAP_START = { cols: 16, rows: 10 } as const
/** A material has at most five variants (material.json \`variants\` 1–5). */
export const BASE_VARIANT_LIMIT = MATERIAL_VARIANT_LIMIT
/** Ratios for 1–5 variants when the map is first made: the board's 70 · 15 · 10 · 5. */
export const BASE_DEFAULT_WEIGHTS: Readonly<Record<number, number[]>> = { 1: [100], 2: [80, 20], 3: [70, 20, 10], 4: [70, 15, 10, 5], 5: [65, 15, 10, 5, 5] }

export function emptyBaseMap(variants: number): BaseMapFile {
  return { schemaVersion: 1, revision: 0, cols: BASE_MAP_START.cols, rows: BASE_MAP_START.rows,
    weights: [...(BASE_DEFAULT_WEIGHTS[Math.max(1, Math.min(BASE_VARIANT_LIMIT, variants))] ?? [100])], seed: 11, pins: {}, decos: [], deco: {},
    confirmed: null, undo: [], redo: [] }
}

/** A number in [0, 1) from the seed and the cell alone (a small integer hash, the same on every machine). */
export function cellRandom(seed: number, x: number, y: number): number {
  let h = (Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(x + 1, 0x85ebca6b) ^ Math.imul(y + 1, 0xc2b2ae35)) >>> 0
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b) >>> 0
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** The variant of cell (x, y): its pin, else drawn by the ratio. */
export function baseVariant(map: BaseMapState, x: number, y: number): number {
  const pin = map.pins[String(y * map.cols + x)]
  if (pin !== undefined && pin < map.weights.length) return pin
  const total = map.weights.reduce((a, b) => a + b, 0)
  if (total <= 0) return 0
  let r = cellRandom(map.seed, x - (map.origin?.x ?? 0), y - (map.origin?.y ?? 0)) * total
  for (let i = 0; i < map.weights.length; i++) {
    r -= map.weights[i]
    if (r < 0) return i
  }
  return map.weights.length - 1
}

/** Cells per variant on this map (the drawn result, said beside each ratio). */
export function baseCounts(map: BaseMapState): number[] {
  const counts = Array<number>(map.weights.length).fill(0)
  for (let y = 0; y < map.rows; y++) for (let x = 0; x < map.cols; x++) counts[baseVariant(map, x, y)]++
  return counts
}

export function baseWeightsProblem(weights: readonly number[], variants: number): string | null {
  if (weights.length !== variants || weights.some((w) => !Number.isInteger(w) || w < 0 || w > 100)) return '비율은 변형마다 0~100%입니다.'
  return weights.reduce((a, b) => a + b, 0) === 100 ? null : '비율의 합이 100%가 되게 해 주세요.'
}

/** 변형 하나의 비율을 바꾼 비율들. 바뀐 만큼을 다음 변형부터 차례로, 모자라면 앞의 변형에서 나눠 합 100%를 지킵니다. */
export function baseWeightsShared(weights: readonly number[], variant: number, value: number): number[] {
  const next = [...weights]
  let owed = value - weights[variant]
  next[variant] = value
  const others = weights.map((_, i) => i).filter((i) => i !== variant).sort((a, b) => Number(a < variant) - Number(b < variant) || (a < variant ? b - a : a - b))
  for (const i of others) {
    const given = Math.min(next[i], owed)
    next[i] -= given
    owed -= given
  }
  return next
}

/** Pins to a variant the material has now (the ones drawn and counted). */
export function basePinCount(map: BaseMapState): number {
  return Object.values(map.pins).filter((v) => v < map.weights.length).length
}

/**
 * The file with a ratio for `count` variants: the one kept for that count, else the default. The ratio it had goes to
 * \`ratios\`; pins, decorations and history stay as they are.
 */
export function baseFitted(file: BaseMapFile, count: number): BaseMapFile {
  if (file.weights.length === count) return file
  const ratios: Record<string, number[]> = { ...file.ratios, [file.weights.length]: [...file.weights] }
  const kept = ratios[count]
  return { ...file, weights: kept?.length === count ? [...kept] : [...(BASE_DEFAULT_WEIGHTS[count] ?? [100])], ratios }
}

export function baseStateOf(file: BaseMapState): BaseMapState {
  return { cols: file.cols, rows: file.rows, weights: [...file.weights], seed: file.seed, ...(file.origin ? { origin: { ...file.origin } } : {}), pins: { ...file.pins }, decos: file.decos.map((d) => ({ ...d })), deco: { ...file.deco } }
}

/** The file after one change: the old state goes on 되돌리기, 다시 하기 and 확정 are cleared. */
export function baseChanged(file: BaseMapFile, next: Partial<BaseMapState>): BaseMapFile {
  return { ...file, ...next, confirmed: null, undo: [...file.undo, baseStateOf(file)].slice(-TEST_MAP_HISTORY), redo: [] }
}

/** A state saved before the map had \`origin\` has none: going back to it goes back to (0, 0). */
function withoutOrigin(file: BaseMapFile): Omit<BaseMapFile, 'origin'> {
  const { origin: _origin, ...rest } = file
  return rest
}

export function baseUndo(file: BaseMapFile): BaseMapFile | null {
  const back = file.undo.at(-1)
  return back ? baseFitted({ ...withoutOrigin(file), ...back, confirmed: null, undo: file.undo.slice(0, -1), redo: [...file.redo, baseStateOf(file)].slice(-TEST_MAP_HISTORY) }, file.weights.length) : null
}

export function baseRedo(file: BaseMapFile): BaseMapFile | null {
  const forward = file.redo.at(-1)
  return forward ? baseFitted({ ...withoutOrigin(file), ...forward, confirmed: null, redo: file.redo.slice(0, -1), undo: [...file.undo, baseStateOf(file)].slice(-TEST_MAP_HISTORY) }, file.weights.length) : null
}

/** Cell indices moved to a new size; cells that fall outside are dropped (pins and decorations alike). */
export function baseResize(map: BaseMapState, cols: number, rows: number, grow: TestMapGrow): Pick<BaseMapState, 'cols' | 'rows' | 'origin' | 'pins' | 'deco'> {
  const ox = grow.startsWith('left') ? cols - map.cols : 0
  const oy = grow.endsWith('up') ? rows - map.rows : 0
  const move = <T>(record: Record<string, T>): Record<string, T> => {
    const out: Record<string, T> = {}
    for (const [key, value] of Object.entries(record)) {
      const i = Number(key), x = i % map.cols + ox, y = Math.floor(i / map.cols) + oy
      if (x >= 0 && y >= 0 && x < cols && y < rows) out[String(y * cols + x)] = value
    }
    return out
  }
  return { cols, rows, origin: { x: (map.origin?.x ?? 0) + ox, y: (map.origin?.y ?? 0) + oy }, pins: move(map.pins), deco: move(map.deco) }
}

/** The rules a decoration must keep (처음 도입 규칙): 막힘 turns on 한 칸 충돌, and a blocked cell cannot be 밟기. */
export function decoFixed(deco: BaseDeco): BaseDeco {
  if (deco.passage !== 'blocked') return deco
  return { ...deco, collision: 'cell', reaction: deco.reaction === 'step' ? 'none' : deco.reaction }
}

/** \`variants\`: the count the file's own ratio is for; its history may be from another count (1–5). */
export function baseMapFileProblem(value: unknown, variants: number): string | null {
  if (!value || typeof value !== 'object') return '바탕 시험 맵 파일을 읽을 수 없습니다.'
  const file = value as Partial<BaseMapFile>
  if (file.schemaVersion !== 1 || !Number.isSafeInteger(file.revision)) return '바탕 시험 맵 파일의 판이 맞지 않습니다.'
  const states = [file as BaseMapState, ...(Array.isArray(file.undo) ? file.undo : []), ...(Array.isArray(file.redo) ? file.redo : [])]
  if (!Array.isArray(file.undo) || !Array.isArray(file.redo) || file.undo.length > TEST_MAP_HISTORY || file.redo.length > TEST_MAP_HISTORY) return '바탕 시험 맵 기록을 읽을 수 없습니다.'
  const ratio = (weights: unknown, count?: number) => Array.isArray(weights) && weights.length >= 1 && weights.length <= BASE_VARIANT_LIMIT
    && (count === undefined || weights.length === count) && weights.every((w) => Number.isInteger(w) && w >= 0 && w <= 100)
  if (file.ratios !== undefined && (!file.ratios || typeof file.ratios !== 'object'
    || Object.entries(file.ratios).some(([count, weights]) => !ratio(weights, Number(count))))) return '변형 수별 비율을 읽을 수 없습니다.'
  for (const state of states) {
    const size = testMapSizeProblem(state.cols, state.rows)
    if (size) return size
    if (!ratio(state.weights, state === file ? variants : undefined)) return '바탕 비율이 변형 수와 맞지 않습니다.'
    if (!Number.isSafeInteger(state.seed)) return '시드를 읽을 수 없습니다.'
    if (state.origin !== undefined && (!Number.isSafeInteger(state.origin?.x) || !Number.isSafeInteger(state.origin?.y))) return '바탕 기준 칸을 읽을 수 없습니다.'
    const cells = state.cols * state.rows
    const index = (key: string) => /^\d+$/.test(key) && Number(key) < cells
    if (!state.pins || Object.entries(state.pins).some(([key, v]) => !index(key) || !Number.isInteger(v) || v < 0 || v >= BASE_VARIANT_LIMIT)) return '고정 칸이 맞지 않습니다.'
    if (!Array.isArray(state.decos) || state.decos.some((d) => !d || typeof d.id !== 'string' || !/^[\w-]{1,40}$/.test(d.id) || typeof d.name !== 'string'
      || !d.name.trim() || d.name.length > 40 || !/^[a-f0-9]{64}$/.test(d.picture?.hash ?? '') || d.picture.ext !== 'png'
      || !(d.passage in DECO_PASSAGE_LABELS) || !(d.collision in DECO_COLLISION_LABELS) || !(d.reaction in DECO_REACTION_LABELS)
      || (d.terrain !== undefined && !validTerrainPictureRule(d.terrain)) || typeof d.actionKey !== 'string' || !/^[\w-]{0,40}$/.test(d.actionKey))) return '장식 정의가 맞지 않습니다.'
    const ids = new Set(state.decos.map(({ id }) => id))
    if (ids.size !== state.decos.length) return '장식 이름표가 겹칩니다.'
    if (!state.deco || Object.entries(state.deco).some(([key, id]) => !index(key) || !ids.has(id))) return '장식 칸이 맞지 않습니다.'
  }
  return null
}
