/**
 * W83 E2: `edgeask.json`, the 16조각 request of a tileset joined from two materials by its 경계 모양
 * (`shared/tileEdgeAsk.ts`). Runs after 받기 follow `accepted.edge`; a request and its 검사 follow `asked.edge`.
 */
import { join } from 'node:path'
import {
  EDGE_ASK_FILE, EDGE_ASK_TEXT_MAX, edgeAskProblem, edgeBandChoices, emptyEdgeAsk, sameEdgeRun,
  type TileEdgeAskFile, type TileEdgeAskView, type TileEdgeRun
} from '../../shared/tileEdgeAsk'
import { EDGE_SHAPE_FILE, edgeFileProblem, edgeHasSidePaint, proposedEdge, withEdgeSideDefaults, type TileEdgeFile } from '../../shared/tileEdgeShape'
import { tilesetJoinsShape, type TilesetSettings } from '../../shared/tileKinds'
import type { AssetHandle } from '../asset'
import { exists, readJson, writeJsonAtomic } from '../fsx'
import { StageStore } from '../stage'
import { readTileRequest } from '../stages/kinds'

const DESIGN_STAGE = '01-design'
import { inTurn } from './tileTestMap'

type Candidate = { id: string; fromCandidate: string | null }

const askPath = (asset: AssetHandle): string => join(asset.dir, EDGE_ASK_FILE)

/** The tileset that has a 16조각 request: 16 pieces, flat or quarter, both sides material assets. */
export async function edgeAskTileset(asset: AssetHandle): Promise<TilesetSettings | null> {
  const request = await readTileRequest(asset)
  if (request?.settings.kind !== 'tileset') return null
  const tileset = request.settings.tileset
  return tileset.layout === 16 && tilesetJoinsShape(tileset) ? tileset : null
}

const area = (tileset: TilesetSettings): number => tileset.tileSize * (tileset.view === 'quarter' ? Math.ceil(tileset.tileSize / 2) : tileset.tileSize)

export async function readEdgeAskFile(asset: AssetHandle, tileset: TilesetSettings): Promise<TileEdgeAskFile | null> {
  if (!(await exists(askPath(asset)))) return null
  const value = await readJson(askPath(asset))
  const problem = edgeAskProblem(value, tileset.tileSize, area(tileset))
  if (problem) throw new Error(problem)
  return value as TileEdgeAskFile
}

/** W84: the file before any request: its 요청 글 goes on from the tileset's 새 에셋 요청 글. */
async function firstEdgeAsk(asset: AssetHandle, tileset: TilesetSettings): Promise<TileEdgeAskFile> {
  return emptyEdgeAsk(tileset.tileSize, (await readTileRequest(asset))?.request ?? '')
}

/** Changes the file in turn with other writers (a missing file starts as `firstEdgeAsk`). */
export function changeEdgeAsk(asset: AssetHandle, tileset: TilesetSettings, change: (file: TileEdgeAskFile) => TileEdgeAskFile): Promise<TileEdgeAskFile> {
  return inTurn(askPath(asset), async () => {
    const next = change(await readEdgeAskFile(asset, tileset) ?? await firstEdgeAsk(asset, tileset))
    const problem = edgeAskProblem(next, tileset.tileSize, area(tileset))
    if (problem) throw new Error(problem)
    await writeJsonAtomic(askPath(asset), next)
    return next
  })
}

async function shapeFile(asset: AssetHandle, tileset: TilesetSettings): Promise<TileEdgeFile | null> {
  const path = join(asset.dir, EDGE_SHAPE_FILE)
  if (!(await exists(path))) return null
  const value = await readJson(path)
  const grid = { width: tileset.tileSize, height: tileset.view === 'quarter' ? Math.ceil(tileset.tileSize / 2) : tileset.tileSize }
  const problem = edgeFileProblem(value, grid)
  if (problem) throw new Error(problem)
  return value as TileEdgeFile
}

async function savedEdge(asset: AssetHandle, tileset: TilesetSettings, band?: number): Promise<TileEdgeRun> {
  const [shape, ask] = await Promise.all([shapeFile(asset, tileset), band === undefined ? readEdgeAskFile(asset, tileset) : null])
  return { values: shape?.values ?? proposedEdge(tileset.tileSize), brush: shape?.brush ?? {}, band: band ?? ask?.band ?? emptyEdgeAsk(tileset.tileSize).band }
}

async function requestEdge(asset: AssetHandle, tileset: TilesetSettings, edge: TileEdgeRun): Promise<TileEdgeRun> {
  const side = edgeHasSidePaint(tileset)
  if (!side || edge.values.side) return edge
  const palette = (await readTileRequest(asset))?.defaults.palette ?? []
  return { ...edge, values: withEdgeSideDefaults(edge.values, side, palette) }
}

/** The shape a request would use now: the saved 경계 모양 (or the 앱 제시 모양) with the chosen 허용 띠. */
export async function liveEdge(asset: AssetHandle, tileset: TilesetSettings, band?: number): Promise<TileEdgeRun> {
  return requestEdge(asset, tileset, await savedEdge(asset, tileset, band))
}

/**
 * The shape runs after 받기 follow (픽셀, 정리, 마무리 검사), or null: the tileset never received pieces by one. The
 * confirmed design's own shape when it was received (A → B → A runs by A's), else the last 받기's.
 */
export async function acceptedEdge(asset: AssetHandle): Promise<TileEdgeRun | null> {
  const tileset = await edgeAskTileset(asset)
  if (!tileset) return null
  const file = await readEdgeAskFile(asset, tileset)
  if (!file || (!file.accepted && !file.received)) return null
  const design = await new StageStore(asset, DESIGN_STAGE).latestVersion()
  return (design?.candidateId && file.received?.[design.candidateId]) || file.accepted?.edge || null
}

/** The shape of the last request (its 경계 다듬기 run and 검사). */
export async function askedEdge(asset: AssetHandle): Promise<TileEdgeRun | null> {
  const tileset = await edgeAskTileset(asset)
  if (!tileset) return null
  return (await readEdgeAskFile(asset, tileset))?.asked?.edge ?? null
}

/**
 * The result of the last request: the candidate taken with 「앱이 만든 모양으로 계속」, else the newest candidate drawn
 * from its base (경계 다듬기, or 막힌 조각만 다시 요청 from an earlier result). 「결과 버리기」 puts away the result and
 * everything it was drawn from: only a candidate added after it can be the result again.
 */
export function edgeResult(file: TileEdgeAskFile, candidates: readonly Candidate[]): TileEdgeAskView['result'] {
  const asked = file.asked
  if (!asked) return null
  if (asked.result) return candidates.some(({ id }) => id === asked.result) ? { candidateId: asked.result, from: asked.result === asked.base ? 'app' : 'ai' } : null
  const family = new Set([asked.base])
  let newest: string | null = null
  for (const { id, fromCandidate } of candidates) {
    if (!fromCandidate || !family.has(fromCandidate)) continue
    family.add(id)
    newest = asked.dropped.includes(id) ? null : id
  }
  return newest ? { candidateId: newest, from: 'ai' } : null
}

/** The tilesets (asset folders) whose 받기 is going on in this app: `accepting` in the view. */
const accepting = new Set<string>()

/** Runs 받기 marked as going on; a second 받기 of the same tileset meanwhile is refused (중복 누르기). */
export async function whileAccepting<T>(asset: AssetHandle, work: () => Promise<T>): Promise<T> {
  if (accepting.has(asset.dir)) throw new Error('이미 받는 중입니다. 끝나면 이 화면이 바뀝니다.')
  accepting.add(asset.dir)
  try {
    return await work()
  } finally {
    accepting.delete(asset.dir)
  }
}

export async function edgeAskView(asset: AssetHandle, tileset: TilesetSettings, candidates: readonly Candidate[]): Promise<TileEdgeAskView> {
  const file = await readEdgeAskFile(asset, tileset) ?? await firstEdgeAsk(asset, tileset)
  const saved = await savedEdge(asset, tileset, file.band)
  const edge = await requestEdge(asset, tileset, saved)
  const accepted = file.accepted
  // A legacy request with no side decoration used the saved shape as-is.
  const compared = accepted?.edge.values.side ? edge : saved
  return {
    file,
    result: edgeResult(file, candidates),
    edgeChanged: !!accepted && !accepted.stopped && !sameEdgeRun({ ...compared, band: accepted.edge.band }, accepted.edge),
    edge,
    accepting: accepting.has(asset.dir)
  }
}

/** The 요청 준비 choices (허용 띠, 요청 글), kept until the next request. */
export function edgePrepProblem(tileset: TilesetSettings, band: number, text: string): string | null {
  if (!edgeBandChoices(tileset.tileSize).includes(band)) return '허용 띠 폭을 다시 골라 주세요.'
  if (!text.trim()) return '요청 글을 적어 주세요.'
  if (text.length > EDGE_ASK_TEXT_MAX) return `요청 글은 ${EDGE_ASK_TEXT_MAX}자까지입니다.`
  return null
}
