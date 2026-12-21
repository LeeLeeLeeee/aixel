/**
 * W83 E2: the 16조각 request of a tileset with a 경계 모양 (`edgeask.json` in the tileset's folder, beside
 * `edgeshape.json`). It keeps what the 요청 준비 screen chose (허용 띠, 요청 글), the shape the last request was made
 * with (`asked`) and the shape the received 16 pieces were made with (`accepted`). Runs after 받기 (픽셀, 정리, 마무리
 * 검사) follow `accepted`, so changing the 경계 모양 later leaves the received pieces as they are until a new request.
 * No file = an older tileset: nothing follows a 경계 모양.
 */
import { edgeBandWidth, edgeValuesProblem, type TileEdgeValues } from './tileEdgeShape'

export const EDGE_ASK_FILE = 'edgeask.json'

/** The shape a request or a received result was made with: values, 붓 고침 and the 허용 띠 (px each side). */
export interface TileEdgeRun {
  values: TileEdgeValues
  brush: Record<string, string>
  band: number
}

export interface TileEdgeAsked {
  edge: TileEdgeRun
  /** The app's own island for this request (시안, tool `compose`): what the AI redraws and 「앱이 만든 모양으로 계속」 takes. */
  base: string
  text: string
  /** The candidate taken as the result: the AI's, or `base` for 「앱이 만든 모양으로 계속」. Null: the newest AI result. */
  result: string | null
  /** Results put away with 「결과 버리기」. */
  dropped: string[]
}

/** 받기 runs 디자인 확정 → 픽셀 → 정리; `stopped` says where it stopped so 「이어서 하기」 starts there. */
export type EdgeAcceptStep = 'design' | 'pixel' | 'clean'

export interface TileEdgeAccepted {
  edge: TileEdgeRun
  candidateId: string
  /** Null once 정리 is confirmed (the 16 pieces are received). */
  stopped: { step: EdgeAcceptStep; reason: string } | null
}

export interface TileEdgeAskFile {
  schemaVersion: 1
  band: number
  text: string
  asked: TileEdgeAsked | null
  accepted: TileEdgeAccepted | null
  /**
   * W83 E2fix2: the shape each received design candidate was made with, so a run from an earlier design confirmed again
   * (A → B → A) uses that design's shape, not the last 받기's. Absent in a file from before.
   */
  received?: Record<string, TileEdgeRun>
}

/** W84: the request when the tileset's own (새 에셋 요청 글) is empty; it names no material (모래·물에 풀이 들어갔음). */
export const EDGE_ASK_TEXT = '경계를 재질에 맞게 자연스럽게 다듬게'
export const EDGE_ASK_TEXT_MAX = 400

export const EDGE_ACCEPT_STEP_LABELS: Readonly<Record<EdgeAcceptStep, string>> = { design: '디자인 확정', pixel: '픽셀', clean: '정리' }

/**
 * The shape the 16조각 screen compares with and 「막힌 조각만 다시 요청」 paints the band of: while a request runs or its
 * result waits (검사, 비교, 받기 전) the one it was asked with, so a 경계 모양 changed since does not move them; before a
 * request the one it would send, with the band chosen on 요청 준비.
 */
export function edgeShownRun(file: Pick<TileEdgeAskFile, 'asked'>, live: TileEdgeRun, band: number, sent: boolean): TileEdgeRun {
  return sent && file.asked ? file.asked.edge : { ...live, band }
}

/** `request`: the tileset's 새 에셋 요청 글, which the 16조각 request goes on from (W84); empty = `EDGE_ASK_TEXT`. */
export function emptyEdgeAsk(tileSize: number, request = ''): TileEdgeAskFile {
  const text = request.trim().slice(0, EDGE_ASK_TEXT_MAX) || EDGE_ASK_TEXT
  return { schemaVersion: 1, band: edgeBandWidth(tileSize), text, asked: null, accepted: null }
}

/** 허용 띠 choices: 2 px, the size's own width and one more (32 px: 2 · 3 · 4). */
export function edgeBandChoices(tileSize: number): number[] {
  const own = edgeBandWidth(tileSize)
  return [...new Set([2, own, own + 1])].sort((a, b) => a - b)
}

export function edgeRunProblem(value: unknown, tileSize: number, area: number): string | null {
  if (!value || typeof value !== 'object') return '요청한 경계 모양을 읽을 수 없습니다.'
  const run = value as Partial<TileEdgeRun>
  const values = edgeValuesProblem(run.values, tileSize)
  if (values) return values
  if (!edgeBandChoices(tileSize).includes(run.band as number)) return '허용 띠 폭이 맞지 않습니다.'
  if (!run.brush || typeof run.brush !== 'object' || Array.isArray(run.brush)) return '붓 고침을 읽을 수 없습니다.'
  for (const pixels of Object.values(run.brush)) if (typeof pixels !== 'string' || pixels.length !== area || /[^.01]/.test(pixels)) return '붓 고침이 조각 크기와 맞지 않습니다.'
  return null
}

export function edgeAskProblem(value: unknown, tileSize: number, area: number): string | null {
  if (!value || typeof value !== 'object') return '16조각 요청 파일을 읽을 수 없습니다.'
  const file = value as Partial<TileEdgeAskFile>
  if (file.schemaVersion !== 1) return '16조각 요청 파일의 판이 맞지 않습니다.'
  if (!edgeBandChoices(tileSize).includes(file.band as number)) return '허용 띠 폭이 맞지 않습니다.'
  if (typeof file.text !== 'string' || file.text.length > EDGE_ASK_TEXT_MAX) return `요청 글은 ${EDGE_ASK_TEXT_MAX}자까지입니다.`
  if (file.asked !== null) {
    const asked = file.asked as Partial<TileEdgeAsked> | undefined
    if (!asked || typeof asked.base !== 'string' || typeof asked.text !== 'string' || !Array.isArray(asked.dropped) ||
      (asked.result !== null && typeof asked.result !== 'string')) return '마지막 요청을 읽을 수 없습니다.'
    const run = edgeRunProblem(asked.edge, tileSize, area)
    if (run) return run
  }
  if (file.accepted !== null) {
    const accepted = file.accepted as Partial<TileEdgeAccepted> | undefined
    if (!accepted || typeof accepted.candidateId !== 'string' || (accepted.stopped !== null &&
      (typeof accepted.stopped !== 'object' || !accepted.stopped || !(accepted.stopped.step in EDGE_ACCEPT_STEP_LABELS)))) return '받은 16조각 기록을 읽을 수 없습니다.'
    const run = edgeRunProblem(accepted.edge, tileSize, area)
    if (run) return run
  }
  if (file.received !== undefined) {
    if (!file.received || typeof file.received !== 'object' || Array.isArray(file.received)) return '받은 16조각 기록을 읽을 수 없습니다.'
    for (const run of Object.values(file.received)) {
      const problem = edgeRunProblem(run, tileSize, area)
      if (problem) return problem
    }
  }
  return null
}

/** Whether two shapes draw the same pieces (값 · 붓 고침 · 허용 띠). */
export function sameEdgeRun(a: TileEdgeRun, b: TileEdgeRun): boolean {
  const keys = (record: Record<string, string>) => Object.keys(record).filter((key) => /[01]/.test(record[key])).sort()
  // W85: 옆뷰 옆면 (`side`) is an object: compared by what it paints, so a received side-view shape is not 「바뀜」 by itself.
  const painted = (side: TileEdgeValues['side']) => side && [side.cap, side.capColor, side.drape, side.brightness].join()
  const valueKeys = new Set([...Object.keys(a.values), ...Object.keys(b.values)] as (keyof TileEdgeValues)[])
  return a.band === b.band && [...valueKeys].every((key) => key === 'side' ? painted(a.values.side) === painted(b.values.side) : a.values[key] === b.values[key]) &&
    keys(a.brush).join() === keys(b.brush).join() && keys(a.brush).every((key) => a.brush[key] === b.brush[key])
}

/** The 16 pieces of a result, as the 검사 found them (before 받기). */
export interface EdgePieceCheck {
  /** Piece number 0–15 (never shown). */
  piece: number
  /** The piece on the test map: how many cells use it (0 = 「안 쓰임」); null when the tileset has no map (쿼터뷰). */
  uses: number | null
  /** Missing material and newly enclosed transparent pixels. */
  empty: number
  /** The subset of empty pixels that should stay transparent and open to the outside. */
  closed: number
  /** Pixels outside the palette. */
  offPalette: number
  /** Seam pixels that differ from a neighbour it can touch. */
  seams: number
  /** Pixels put back to the shape outside the band (알림). */
  restored: number
  /** Changed pixels inside the band and the band's size. */
  changed: number
  band: number
  /** The piece as checked (after putting back), and the marks: the remaining errors (빨강) and what was put back (파랑). */
  picture: string
  /** The same piece of the island the request sent, as 비교 shows it (경계 모양 side). */
  sent: string
  errors: { x: number; y: number }[]
  putBack: { x: number; y: number }[]
  specks: { x: number; y: number }[]
}

export interface EdgeCheckReport {
  candidateId: string
  /** Who drew it: the AI, or the app (앱이 만든 모양). */
  from: 'ai' | 'app'
  /** The result island after putting back (data: URL), and the app's island (경계 모양) for 밀어 보기 · 겹쳐 보기. */
  result: string
  shape: string
  /** Width and height of the island in px. */
  width: number
  height: number
  pieces: EdgePieceCheck[]
  pairs: number
  seamPixels: number
  restored: number
  /** 「빈 곳」 below: pixels drawn on the place the 경계 모양 keeps empty (outside the band), cleared before the fit (알림). */
  cleared: number
  specks: number
  changed: number
  band: number
  /** The 70% notice: changed pixels over the band. */
  manyChanged: boolean
  /** Checks the 픽셀 fit itself gave (크기, 칸 맞춤 …) that failed, as text. */
  fitProblems: string[]
  /** Where each piece sits on the island (px), for 「막힌 조각만 다시 요청」. */
  places: { x: number; y: number; piece: number }[]
  /** Colours 「픽셀로 고치기」 may use (the shape's own, the palette and the two materials'). */
  palette: string[]
}

export const EDGE_MANY_CHANGED = 0.7

/** 「어긋난 N픽셀을 모양대로 채우기」 or 「픽셀로 고치기」 on one piece (its pixels, piece-local). */
export type EdgeFix = { kind: 'fill'; piece: number } | { kind: 'paint'; piece: number; pixels: { x: number; y: number; color: string }[] }

export type EdgeReply<T> = ({ ok: true } & T) | { ok: false; error: string }

/** Pieces still blocked (막힘) in a report. */
export function edgeBlockedPieces(report: EdgeCheckReport): EdgePieceCheck[] {
  return report.pieces.filter(({ empty, offPalette, seams }) => empty + offPalette + seams > 0)
}

export interface TileEdgeAskView {
  file: TileEdgeAskFile
  /** The candidate that is the result now (AI or app), or null. */
  result: { candidateId: string; from: 'ai' | 'app' } | null
  /** 「경계 모양 바뀜 · 다시 요청 필요」: the 경계 모양 now differs from the one the received pieces were made with. */
  edgeChanged: boolean
  /** The shape a request would use now (edgeshape.json or the 앱 제시 모양). */
  edge: TileEdgeRun
  /** 받기 is going on in this app now (a screen opened meanwhile waits for it instead of offering 「이어서 하기」). */
  accepting: boolean
}
